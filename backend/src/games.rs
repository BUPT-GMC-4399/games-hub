use std::{
    collections::HashSet,
    fs,
    io::{self, Cursor, Read},
    path::{Component, Path, PathBuf},
};

use chrono::{DateTime, Utc};
use poem::{
    Response, handler,
    http::{HeaderValue, StatusCode, header},
    web::{Data, Field, Json, Multipart, Path as PathParam, Query, cookie::CookieJar},
};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, Postgres, QueryBuilder};
use tokio::io::AsyncReadExt;
use uuid::Uuid;
use zip::ZipArchive;

use crate::{
    auth::{current_user_opt, require_user},
    error::{AppError, AppResult},
    state::AppState,
};

const MAX_HTML_BYTES: usize = 20 * 1024 * 1024; // 20 MiB single HTML upload limit
const MAX_ZIP_BYTES: usize = 60 * 1024 * 1024; // 60 MiB compressed ZIP upload limit
const MAX_UNCOMPRESSED_BYTES: u64 = 120 * 1024 * 1024; // 120 MiB zip bomb guard
const MAX_ZIP_FILES: usize = 1000;
const MAX_COVER_BYTES: usize = 5 * 1024 * 1024; // 5 MiB cover image limit

const ALLOWED_CATEGORIES: &[&str] = &[
    "arcade", "action", "puzzle", "strategy", "rpg", "3d", "rhythm", "casual", "other",
];

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct GameItem {
    pub id: Uuid,
    pub slug: String,
    pub title: String,
    pub summary: String,
    pub kind: String,
    pub category: String,
    pub tags: Vec<String>,
    pub cover_file: Option<String>,
    pub entry_file: String,
    pub file_size_bytes: i64,
    pub play_count: i64,
    pub like_count: i64,
    pub comment_count: i64,
    pub liked_by_me: bool,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub author_id: Uuid,
    pub author_username: String,
    pub author_display_name: String,
    pub author_avatar_hue: i16,
    pub author_avatar_version: Option<Uuid>,
}

#[derive(Debug, Serialize)]
pub struct GameDetail {
    #[serde(flatten)]
    pub item: GameItem,
    pub description: String,
    pub play_url: String,
    pub cover_url: Option<String>,
    pub author_bio: String,
    pub author_follower_count: i64,
    pub author_followed_by_me: bool,
}

#[derive(Debug, Serialize)]
pub struct GamesListResp {
    pub items: Vec<GameCardResp>,
    pub total: i64,
}

#[derive(Debug, Serialize)]
pub struct GameCardResp {
    #[serde(flatten)]
    pub item: GameItem,
    pub play_url: String,
    pub cover_url: Option<String>,
}

impl From<GameItem> for GameCardResp {
    fn from(item: GameItem) -> Self {
        let play_url = format!("/play-files/{}/{}", item.id, item.entry_file);
        let cover_url = item.cover_file.as_ref().map(|f| format!("/covers/{f}"));
        Self {
            item,
            play_url,
            cover_url,
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct ListGamesQuery {
    pub q: Option<String>,
    pub kind: Option<String>,
    pub category: Option<String>,
    pub tag: Option<String>,
    pub author: Option<String>,
    pub sort: Option<String>,
    pub following: Option<bool>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

#[derive(Debug, Serialize)]
pub struct PlayResp {
    pub play_count: i64,
}

pub fn make_slug(title: &str) -> String {
    let mut slug = String::new();
    let mut prev_dash = false;
    for ch in title.chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash && !slug.is_empty() {
            slug.push('-');
            prev_dash = true;
        }
        if slug.len() >= 36 {
            break;
        }
    }
    let slug = slug.trim_matches('-');
    let suffix = &Uuid::new_v4().simple().to_string()[..6];
    if slug.is_empty() {
        format!("game-{suffix}")
    } else {
        format!("{slug}-{suffix}")
    }
}

fn normalize_category(raw: &str) -> String {
    let c = raw.trim().to_ascii_lowercase();
    if ALLOWED_CATEGORIES.contains(&c.as_str()) {
        c
    } else {
        "arcade".to_owned()
    }
}

fn parse_tags(raw: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    raw.split([',', '，', '#'])
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty() && s.chars().count() <= 20)
        .filter(|s| seen.insert(s.clone()))
        .take(6)
        .collect()
}

fn sanitize_rel_path(raw: &str) -> Option<PathBuf> {
    let normalized = raw.replace('\\', "/");
    if normalized.contains('\0') {
        return None;
    }
    let mut out = PathBuf::new();
    for comp in Path::new(&normalized).components() {
        match comp {
            Component::Normal(part) => {
                let s = part.to_str()?;
                if s.is_empty() || s == "." || s == ".." {
                    return None;
                }
                out.push(s);
            }
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    if out.as_os_str().is_empty() {
        None
    } else {
        Some(out)
    }
}

fn should_skip_archive_path(path: &Path) -> bool {
    path.components().any(|c| {
        let s = c.as_os_str().to_string_lossy();
        s == "__MACOSX" || s == ".DS_Store" || s.starts_with("._")
    })
}

pub struct StoredBundle {
    pub kind: String,
    pub entry_file: String,
    pub file_size_bytes: i64,
}

/// Validates and stores an uploaded `.html`/`.htm` or `.zip` game bundle into `dest_dir`.
pub fn store_game_bundle(filename: &str, bytes: &[u8], dest_dir: &Path) -> AppResult<StoredBundle> {
    let ext = Path::new(filename)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    let parent = dest_dir
        .parent()
        .ok_or_else(|| AppError::internal("invalid game destination dir"))?;
    fs::create_dir_all(parent)?;
    let tmp_dir = parent.join(format!(".tmp-{}", Uuid::new_v4().simple()));
    fs::create_dir_all(&tmp_dir)?;

    let res = match ext.as_str() {
        "html" | "htm" => {
            if bytes.is_empty() || bytes.len() > MAX_HTML_BYTES {
                Err(AppError::bad_request("HTML file must be 1B - 20MB"))
            } else {
                fs::write(tmp_dir.join("index.html"), bytes)?;
                Ok(StoredBundle {
                    kind: "single_html".to_owned(),
                    entry_file: "index.html".to_owned(),
                    file_size_bytes: bytes.len() as i64,
                })
            }
        }
        "zip" => extract_zip_bundle(bytes, &tmp_dir),
        _ => Err(AppError::bad_request(
            "only .html, .htm, or .zip game packages are supported",
        )),
    };

    match res {
        Ok(bundle) => {
            if dest_dir.exists() {
                fs::remove_dir_all(dest_dir)?;
            }
            fs::rename(&tmp_dir, dest_dir)?;
            Ok(bundle)
        }
        Err(err) => {
            let _ = fs::remove_dir_all(&tmp_dir);
            Err(err)
        }
    }
}

fn extract_zip_bundle(bytes: &[u8], tmp_dir: &Path) -> AppResult<StoredBundle> {
    if bytes.is_empty() || bytes.len() > MAX_ZIP_BYTES {
        return Err(AppError::bad_request("ZIP archive must be 1B - 60MB"));
    }

    let mut archive = ZipArchive::new(Cursor::new(bytes))
        .map_err(|_| AppError::bad_request("invalid ZIP archive"))?;

    // Pass 1: collect sanitized file paths to detect if everything sits under a single root folder.
    let mut entries: Vec<(usize, PathBuf)> = Vec::new();
    for i in 0..archive.len() {
        let entry = archive
            .by_index(i)
            .map_err(|_| AppError::bad_request("corrupted ZIP entry"))?;
        if entry.is_dir() {
            continue;
        }
        if entry.is_symlink() {
            return Err(AppError::bad_request("symlinks are not allowed in ZIP"));
        }
        let Some(rel) = sanitize_rel_path(entry.name()) else {
            return Err(AppError::bad_request("unsafe file path in ZIP archive"));
        };
        if should_skip_archive_path(&rel) {
            continue;
        }
        entries.push((i, rel));
        if entries.len() > MAX_ZIP_FILES {
            return Err(AppError::bad_request(format!(
                "too many files in ZIP (max {MAX_ZIP_FILES})"
            )));
        }
    }

    if entries.is_empty() {
        return Err(AppError::bad_request("ZIP archive contains no files"));
    }

    let common_root: Option<String> = {
        let first_root = entries[0]
            .1
            .components()
            .next()
            .and_then(|c| c.as_os_str().to_str())
            .map(str::to_owned);
        match first_root {
            Some(ref root)
                if entries
                    .iter()
                    .all(|(_, p)| p.components().count() > 1 && p.starts_with(root)) =>
            {
                Some(root.clone())
            }
            _ => None,
        }
    };

    let mut total_bytes: u64 = 0;
    let mut root_html_files: Vec<String> = Vec::new();
    let mut has_index_html = false;

    for (idx, rel) in entries {
        let final_rel = match &common_root {
            Some(root) => rel.strip_prefix(root).unwrap_or(&rel).to_path_buf(),
            None => rel,
        };
        if final_rel.as_os_str().is_empty() {
            continue;
        }

        if final_rel.components().count() == 1
            && let Some(name) = final_rel.file_name().and_then(|n| n.to_str())
        {
            let lower = name.to_ascii_lowercase();
            if lower == "index.html" {
                has_index_html = true;
            } else if lower.ends_with(".html") || lower.ends_with(".htm") {
                root_html_files.push(name.to_owned());
            }
        }

        let target = tmp_dir.join(&final_rel);
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)?;
        }

        let mut entry = archive
            .by_index(idx)
            .map_err(|_| AppError::bad_request("corrupted ZIP entry"))?;
        let mut out = fs::File::create(&target)?;
        let mut limited = entry
            .by_ref()
            .take(MAX_UNCOMPRESSED_BYTES.saturating_sub(total_bytes) + 1);
        let written = io::copy(&mut limited, &mut out)?;
        total_bytes = total_bytes.saturating_add(written);
        if total_bytes > MAX_UNCOMPRESSED_BYTES {
            return Err(AppError::bad_request(
                "ZIP uncompressed size exceeds 120MB limit",
            ));
        }
    }

    let entry_file = if has_index_html {
        "index.html".to_owned()
    } else if root_html_files.len() == 1 {
        root_html_files.remove(0)
    } else {
        return Err(AppError::bad_request(
            "ZIP bundle must contain index.html (or a single root .html file)",
        ));
    };

    Ok(StoredBundle {
        kind: "zip_bundle".to_owned(),
        entry_file,
        file_size_bytes: total_bytes as i64,
    })
}

fn store_cover_image(
    filename: &str,
    bytes: &[u8],
    covers_dir: &Path,
    game_id: Uuid,
) -> AppResult<String> {
    if bytes.is_empty() || bytes.len() > MAX_COVER_BYTES {
        return Err(AppError::bad_request("cover image must be 1B - 5MB"));
    }
    let ext = Path::new(filename)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let safe_ext = match ext.as_str() {
        "png" | "jpg" | "jpeg" | "webp" | "gif" => ext,
        _ => {
            return Err(AppError::bad_request(
                "cover image must be png, jpg, webp, or gif",
            ));
        }
    };
    fs::create_dir_all(covers_dir)?;
    let cover_name = format!(
        "{}-{}.{}",
        game_id.simple(),
        &Uuid::new_v4().simple().to_string()[..6],
        safe_ext
    );
    fs::write(covers_dir.join(&cover_name), bytes)?;
    Ok(cover_name)
}

#[handler]
pub async fn list_games(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    Query(query): Query<ListGamesQuery>,
) -> AppResult<Json<GamesListResp>> {
    let viewer = current_user_opt(state, jar).await?;
    let viewer_id = viewer.as_ref().map(|u| u.id);
    let limit = query.limit.unwrap_or(24).clamp(1, 60);
    let offset = query.offset.unwrap_or(0).max(0);

    if query.following == Some(true) && viewer_id.is_none() {
        return Ok(Json(GamesListResp {
            items: Vec::new(),
            total: 0,
        }));
    }

    let push_filters = |qb: &mut QueryBuilder<'_, Postgres>| {
        qb.push(" WHERE 1=1");
        if let Some(ref q) = query.q {
            let trimmed = q.trim();
            if !trimmed.is_empty() {
                let pattern = format!("%{trimmed}%");
                qb.push(" AND (g.title ILIKE ")
                    .push_bind(pattern.clone())
                    .push(" OR g.summary ILIKE ")
                    .push_bind(pattern.clone())
                    .push(" OR u.username ILIKE ")
                    .push_bind(pattern.clone())
                    .push(" OR u.display_name ILIKE ")
                    .push_bind(pattern)
                    .push(")");
            }
        }
        if let Some(ref kind) = query.kind
            && matches!(kind.as_str(), "single_html" | "zip_bundle")
        {
            qb.push(" AND g.kind = ").push_bind(kind.clone());
        }
        if let Some(ref cat) = query.category
            && !cat.is_empty()
            && cat != "all"
        {
            qb.push(" AND g.category = ")
                .push_bind(cat.to_ascii_lowercase());
        }
        if let Some(ref tag) = query.tag {
            let t = tag.trim().to_ascii_lowercase();
            if !t.is_empty() {
                qb.push(" AND ").push_bind(t).push(" = ANY(g.tags)");
            }
        }
        if let Some(ref author) = query.author {
            let a = author.trim().to_ascii_lowercase();
            if !a.is_empty() {
                qb.push(" AND u.username = ").push_bind(a);
            }
        }
        if query.following == Some(true)
            && let Some(uid) = viewer_id
        {
            qb.push(" AND EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = ")
                .push_bind(uid)
                .push(" AND f.followee_id = g.author_id)");
        }
    };

    let mut count_qb = QueryBuilder::<Postgres>::new(
        "SELECT COUNT(*) FROM games g JOIN users u ON u.id = g.author_id",
    );
    push_filters(&mut count_qb);
    let total: i64 = count_qb.build_query_scalar().fetch_one(&state.db).await?;

    let mut qb = QueryBuilder::<Postgres>::new(
        "SELECT
            g.id, g.slug, g.title, g.summary, g.kind, g.category, g.tags,
            g.cover_file, g.entry_file, g.file_size_bytes, g.play_count,
            (SELECT COUNT(*) FROM game_likes gl WHERE gl.game_id = g.id) AS like_count,
            (SELECT COUNT(*) FROM comments c WHERE c.game_id = g.id) AS comment_count,
            CASE WHEN ",
    );
    qb.push_bind(viewer_id);
    qb.push(
        "::uuid IS NULL THEN FALSE ELSE EXISTS (
                SELECT 1 FROM game_likes gl WHERE gl.game_id = g.id AND gl.user_id = ",
    );
    qb.push_bind(viewer_id);
    qb.push(
        ") END AS liked_by_me,
            g.created_at, g.updated_at,
            u.id AS author_id, u.username AS author_username,
            u.display_name AS author_display_name, u.avatar_hue AS author_avatar_hue, u.avatar_version AS author_avatar_version
         FROM games g
         JOIN users u ON u.id = g.author_id",
    );
    push_filters(&mut qb);

    match query.sort.as_deref().unwrap_or("trending") {
        "newest" => qb.push(" ORDER BY g.created_at DESC"),
        "plays" => qb.push(" ORDER BY g.play_count DESC, g.created_at DESC"),
        "likes" => qb.push(" ORDER BY like_count DESC, g.play_count DESC"),
        _ => qb.push(
            " ORDER BY ((SELECT COUNT(*) FROM game_likes gl WHERE gl.game_id = g.id) * 4 + g.play_count) DESC, g.created_at DESC",
        ),
    };
    qb.push(" LIMIT ")
        .push_bind(limit)
        .push(" OFFSET ")
        .push_bind(offset);

    let rows: Vec<GameItem> = qb.build_query_as().fetch_all(&state.db).await?;
    Ok(Json(GamesListResp {
        items: rows.into_iter().map(GameCardResp::from).collect(),
        total,
    }))
}

pub async fn fetch_game_detail(
    state: &AppState,
    slug: &str,
    viewer_id: Option<Uuid>,
) -> AppResult<GameDetail> {
    #[derive(FromRow)]
    struct DetailRow {
        id: Uuid,
        slug: String,
        title: String,
        summary: String,
        description: String,
        kind: String,
        category: String,
        tags: Vec<String>,
        cover_file: Option<String>,
        entry_file: String,
        file_size_bytes: i64,
        play_count: i64,
        like_count: i64,
        comment_count: i64,
        liked_by_me: bool,
        created_at: DateTime<Utc>,
        updated_at: DateTime<Utc>,
        author_id: Uuid,
        author_username: String,
        author_display_name: String,
        author_avatar_hue: i16,
        author_avatar_version: Option<Uuid>,
        author_bio: String,
        author_follower_count: i64,
        author_followed_by_me: bool,
    }

    let row = sqlx::query_as::<_, DetailRow>(
        "SELECT
            g.id, g.slug, g.title, g.summary, g.description, g.kind, g.category, g.tags,
            g.cover_file, g.entry_file, g.file_size_bytes, g.play_count,
            (SELECT COUNT(*) FROM game_likes gl WHERE gl.game_id = g.id) AS like_count,
            (SELECT COUNT(*) FROM comments c WHERE c.game_id = g.id) AS comment_count,
            CASE WHEN $2::uuid IS NULL THEN FALSE ELSE EXISTS (
                SELECT 1 FROM game_likes gl WHERE gl.game_id = g.id AND gl.user_id = $2
            ) END AS liked_by_me,
            g.created_at, g.updated_at,
            u.id AS author_id, u.username AS author_username,
            u.display_name AS author_display_name, u.avatar_hue AS author_avatar_hue, u.avatar_version AS author_avatar_version,
            u.bio AS author_bio,
            (SELECT COUNT(*) FROM follows f WHERE f.followee_id = u.id) AS author_follower_count,
            CASE WHEN $2::uuid IS NULL THEN FALSE ELSE EXISTS (
                SELECT 1 FROM follows f WHERE f.follower_id = $2 AND f.followee_id = u.id
            ) END AS author_followed_by_me
         FROM games g
         JOIN users u ON u.id = g.author_id
         WHERE g.slug = $1",
    )
    .bind(slug)
    .bind(viewer_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::not_found("game not found"))?;

    let play_url = format!("/play-files/{}/{}", row.id, row.entry_file);
    let cover_url = row.cover_file.as_ref().map(|f| format!("/covers/{f}"));

    Ok(GameDetail {
        item: GameItem {
            id: row.id,
            slug: row.slug,
            title: row.title,
            summary: row.summary,
            kind: row.kind,
            category: row.category,
            tags: row.tags,
            cover_file: row.cover_file,
            entry_file: row.entry_file,
            file_size_bytes: row.file_size_bytes,
            play_count: row.play_count,
            like_count: row.like_count,
            comment_count: row.comment_count,
            liked_by_me: row.liked_by_me,
            created_at: row.created_at,
            updated_at: row.updated_at,
            author_id: row.author_id,
            author_username: row.author_username,
            author_display_name: row.author_display_name,
            author_avatar_hue: row.author_avatar_hue,
            author_avatar_version: row.author_avatar_version,
        },
        description: row.description,
        play_url,
        cover_url,
        author_bio: row.author_bio,
        author_follower_count: row.author_follower_count,
        author_followed_by_me: row.author_followed_by_me,
    })
}

#[handler]
pub async fn get_game(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    PathParam(slug): PathParam<String>,
) -> AppResult<Json<GameDetail>> {
    let viewer_id = current_user_opt(state, jar).await?.map(|u| u.id);
    Ok(Json(fetch_game_detail(state, &slug, viewer_id).await?))
}

struct ParsedGameForm {
    title: Option<String>,
    summary: Option<String>,
    description: Option<String>,
    category: Option<String>,
    tags: Option<String>,
    game_file: Option<(String, Vec<u8>)>,
    cover_file: Option<(String, Vec<u8>)>,
}

async fn read_bounded_field(field: Field, max_bytes: usize) -> AppResult<Vec<u8>> {
    let mut reader = field.into_async_read().take((max_bytes + 1) as u64);
    let mut buf = Vec::new();
    reader
        .read_to_end(&mut buf)
        .await
        .map_err(|_| AppError::bad_request("failed to read uploaded file"))?;
    if buf.len() > max_bytes {
        return Err(AppError::bad_request(format!(
            "uploaded file exceeds {}MB limit",
            max_bytes / (1024 * 1024)
        )));
    }
    Ok(buf)
}

async fn parse_game_multipart(mut multipart: Multipart) -> AppResult<ParsedGameForm> {
    let mut form = ParsedGameForm {
        title: None,
        summary: None,
        description: None,
        category: None,
        tags: None,
        game_file: None,
        cover_file: None,
    };

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|_| AppError::bad_request("invalid multipart payload"))?
    {
        let name = field.name().unwrap_or("").to_owned();
        match name.as_str() {
            "title" => form.title = Some(field.text().await.unwrap_or_default()),
            "summary" => form.summary = Some(field.text().await.unwrap_or_default()),
            "description" => form.description = Some(field.text().await.unwrap_or_default()),
            "category" => form.category = Some(field.text().await.unwrap_or_default()),
            "tags" => form.tags = Some(field.text().await.unwrap_or_default()),
            "game_file" => {
                let filename = field.file_name().unwrap_or("index.html").to_owned();
                let bytes = read_bounded_field(field, MAX_ZIP_BYTES).await?;
                if !bytes.is_empty() {
                    form.game_file = Some((filename, bytes));
                }
            }
            "cover_file" => {
                let filename = field.file_name().unwrap_or("cover.png").to_owned();
                let bytes = read_bounded_field(field, MAX_COVER_BYTES).await?;
                if !bytes.is_empty() {
                    form.cover_file = Some((filename, bytes));
                }
            }
            _ => {}
        }
    }
    Ok(form)
}

#[handler]
pub async fn upload_game(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    multipart: Multipart,
) -> AppResult<Json<GameDetail>> {
    let user = require_user(state, jar).await?;
    let form = parse_game_multipart(multipart).await?;

    let title = form.title.as_deref().unwrap_or("").trim().to_owned();
    if title.is_empty() || title.chars().count() > 80 {
        return Err(AppError::bad_request("title must be 1-80 characters"));
    }
    let summary = form.summary.as_deref().unwrap_or("").trim().to_owned();
    if summary.chars().count() > 200 {
        return Err(AppError::bad_request("summary max 200 characters"));
    }
    let description = form.description.as_deref().unwrap_or("").trim().to_owned();
    if description.chars().count() > 4000 {
        return Err(AppError::bad_request("description max 4000 characters"));
    }
    let category = normalize_category(form.category.as_deref().unwrap_or("arcade"));
    let tags = parse_tags(form.tags.as_deref().unwrap_or(""));

    let (game_filename, game_bytes) = form
        .game_file
        .ok_or_else(|| AppError::bad_request("please upload an .html or .zip game file"))?;

    let game_id = Uuid::new_v4();
    let slug = make_slug(&title);
    let dest_dir = state.games_dir().join(game_id.to_string());
    let bundle = tokio::task::spawn_blocking(move || {
        store_game_bundle(&game_filename, &game_bytes, &dest_dir)
    })
    .await
    .map_err(AppError::internal)??;

    let cover_file = if let Some((cover_name, cover_bytes)) = form.cover_file {
        let covers_dir = state.covers_dir();
        let stored = tokio::task::spawn_blocking(move || {
            store_cover_image(&cover_name, &cover_bytes, &covers_dir, game_id)
        })
        .await
        .map_err(AppError::internal)??;
        Some(stored)
    } else {
        None
    };

    let insert_res = sqlx::query(
        "INSERT INTO games (id, slug, author_id, title, summary, description, kind, category, tags, cover_file, entry_file, file_size_bytes)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)",
    )
    .bind(game_id)
    .bind(&slug)
    .bind(user.id)
    .bind(&title)
    .bind(&summary)
    .bind(&description)
    .bind(&bundle.kind)
    .bind(&category)
    .bind(&tags)
    .bind(&cover_file)
    .bind(&bundle.entry_file)
    .bind(bundle.file_size_bytes)
    .execute(&state.db)
    .await;

    if let Err(err) = insert_res {
        let _ = fs::remove_dir_all(state.games_dir().join(game_id.to_string()));
        if let Some(ref cf) = cover_file {
            let _ = fs::remove_file(state.covers_dir().join(cf));
        }
        return Err(err.into());
    }

    Ok(Json(fetch_game_detail(state, &slug, Some(user.id)).await?))
}

#[handler]
pub async fn update_game(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    PathParam(slug): PathParam<String>,
    multipart: Multipart,
) -> AppResult<Json<GameDetail>> {
    let user = require_user(state, jar).await?;
    let existing = fetch_game_detail(state, &slug, Some(user.id)).await?;
    if existing.item.author_id != user.id {
        return Err(AppError::forbidden("only the creator can edit this game"));
    }

    let form = parse_game_multipart(multipart).await?;
    let title = match form.title {
        Some(v) => {
            let t = v.trim();
            if t.is_empty() || t.chars().count() > 80 {
                return Err(AppError::bad_request("title must be 1-80 characters"));
            }
            t.to_owned()
        }
        None => existing.item.title,
    };
    let summary = match form.summary {
        Some(v) => {
            let s = v.trim();
            if s.chars().count() > 200 {
                return Err(AppError::bad_request("summary max 200 characters"));
            }
            s.to_owned()
        }
        None => existing.item.summary,
    };
    let description = match form.description {
        Some(v) => {
            let d = v.trim();
            if d.chars().count() > 4000 {
                return Err(AppError::bad_request("description max 4000 characters"));
            }
            d.to_owned()
        }
        None => existing.description,
    };
    let category = form
        .category
        .as_deref()
        .map(normalize_category)
        .unwrap_or(existing.item.category);
    let tags = form
        .tags
        .as_deref()
        .map(parse_tags)
        .unwrap_or(existing.item.tags);

    let game_id = existing.item.id;
    let (kind, entry_file, file_size_bytes) = if let Some((fname, bytes)) = form.game_file {
        let dest = state.games_dir().join(game_id.to_string());
        let bundle = tokio::task::spawn_blocking(move || store_game_bundle(&fname, &bytes, &dest))
            .await
            .map_err(AppError::internal)??;
        (bundle.kind, bundle.entry_file, bundle.file_size_bytes)
    } else {
        (
            existing.item.kind,
            existing.item.entry_file,
            existing.item.file_size_bytes,
        )
    };

    let cover_file = if let Some((cname, cbytes)) = form.cover_file {
        let covers_dir = state.covers_dir();
        let stored = tokio::task::spawn_blocking(move || {
            store_cover_image(&cname, &cbytes, &covers_dir, game_id)
        })
        .await
        .map_err(AppError::internal)??;
        if let Some(ref old_cover) = existing.item.cover_file {
            let _ = fs::remove_file(state.covers_dir().join(old_cover));
        }
        Some(stored)
    } else {
        existing.item.cover_file
    };

    sqlx::query(
        "UPDATE games
         SET title = $1, summary = $2, description = $3, kind = $4, category = $5,
             tags = $6, cover_file = $7, entry_file = $8, file_size_bytes = $9, updated_at = NOW()
         WHERE id = $10",
    )
    .bind(&title)
    .bind(&summary)
    .bind(&description)
    .bind(&kind)
    .bind(&category)
    .bind(&tags)
    .bind(&cover_file)
    .bind(&entry_file)
    .bind(file_size_bytes)
    .bind(game_id)
    .execute(&state.db)
    .await?;

    Ok(Json(fetch_game_detail(state, &slug, Some(user.id)).await?))
}

#[handler]
pub async fn delete_game(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    PathParam(slug): PathParam<String>,
) -> AppResult<StatusCode> {
    let user = require_user(state, jar).await?;
    let existing = fetch_game_detail(state, &slug, Some(user.id)).await?;
    if existing.item.author_id != user.id {
        return Err(AppError::forbidden("only the creator can delete this game"));
    }

    sqlx::query("DELETE FROM games WHERE id = $1")
        .bind(existing.item.id)
        .execute(&state.db)
        .await?;

    let _ = fs::remove_dir_all(state.games_dir().join(existing.item.id.to_string()));
    if let Some(ref cf) = existing.item.cover_file {
        let _ = fs::remove_file(state.covers_dir().join(cf));
    }
    Ok(StatusCode::NO_CONTENT)
}

#[handler]
pub async fn record_play(
    Data(state): Data<&AppState>,
    PathParam(slug): PathParam<String>,
) -> AppResult<Json<PlayResp>> {
    let play_count: i64 = sqlx::query_scalar(
        "UPDATE games SET play_count = play_count + 1 WHERE slug = $1 RETURNING play_count",
    )
    .bind(&slug)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::not_found("game not found"))?;
    Ok(Json(PlayResp { play_count }))
}

#[handler]
pub async fn serve_play_file(
    Data(state): Data<&AppState>,
    PathParam((id, rel_path)): PathParam<(Uuid, String)>,
) -> AppResult<Response> {
    let safe_rel =
        sanitize_rel_path(&rel_path).ok_or_else(|| AppError::bad_request("invalid asset path"))?;
    let full = state.games_dir().join(id.to_string()).join(&safe_rel);
    if !full.is_file() {
        return Err(AppError::not_found("game file not found"));
    }

    let bytes = tokio::fs::read(&full).await?;
    let mime = mime_guess::from_path(&full)
        .first_or_octet_stream()
        .essence_str()
        .to_owned();
    let content_type = if mime == "text/html" {
        "text/html; charset=utf-8".to_owned()
    } else if mime == "application/javascript" || mime == "text/javascript" {
        "text/javascript; charset=utf-8".to_owned()
    } else {
        mime
    };

    Ok(Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, content_type)
        // Sandbox iframe has opaque origin (no allow-same-origin); allow game assets to load via CORS.
        .header(
            header::ACCESS_CONTROL_ALLOW_ORIGIN,
            HeaderValue::from_static("*"),
        )
        .header(
            "Cross-Origin-Resource-Policy",
            HeaderValue::from_static("cross-origin"),
        )
        .header(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        )
        .header(
            header::CACHE_CONTROL,
            HeaderValue::from_static("public, max-age=60"),
        )
        .body(bytes))
}

#[handler]
pub async fn serve_cover(
    Data(state): Data<&AppState>,
    PathParam(file): PathParam<String>,
) -> AppResult<Response> {
    if file.contains('/') || file.contains('\\') || file.contains("..") || file.is_empty() {
        return Err(AppError::bad_request("invalid cover path"));
    }
    let full = state.covers_dir().join(&file);
    if !full.is_file() {
        return Err(AppError::not_found("cover not found"));
    }
    let bytes = tokio::fs::read(&full).await?;
    let mime = mime_guess::from_path(&full)
        .first_or_octet_stream()
        .essence_str()
        .to_owned();
    Ok(Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header(
            header::CACHE_CONTROL,
            HeaderValue::from_static("public, max-age=86400"),
        )
        .body(bytes))
}

#[cfg(test)]
mod tests {
    use std::io::Write;
    use tempfile::tempdir;
    use zip::{ZipWriter, write::SimpleFileOptions};

    use super::*;

    fn build_zip(files: &[(&str, &[u8])]) -> Vec<u8> {
        let mut buf = Cursor::new(Vec::new());
        {
            let mut zw = ZipWriter::new(&mut buf);
            let opts = SimpleFileOptions::default();
            for (name, data) in files {
                zw.start_file(*name, opts).unwrap();
                zw.write_all(data).unwrap();
            }
            zw.finish().unwrap();
        }
        buf.into_inner()
    }

    #[test]
    fn stores_single_html_game() {
        let dir = tempdir().unwrap();
        let dest = dir.path().join("g1");
        let bundle = store_game_bundle("pong.html", b"<h1>Pong</h1>", &dest).unwrap();
        assert_eq!(bundle.kind, "single_html");
        assert_eq!(bundle.entry_file, "index.html");
        assert_eq!(
            fs::read_to_string(dest.join("index.html")).unwrap(),
            "<h1>Pong</h1>"
        );
    }

    #[test]
    fn unwraps_single_root_folder_in_zip() {
        let dir = tempdir().unwrap();
        let dest = dir.path().join("g2");
        let z = build_zip(&[
            ("my-game/index.html", b"<html>ok</html>"),
            ("my-game/js/app.js", b"console.log(1)"),
        ]);
        let bundle = store_game_bundle("dist.zip", &z, &dest).unwrap();
        assert_eq!(bundle.kind, "zip_bundle");
        assert_eq!(bundle.entry_file, "index.html");
        assert!(dest.join("index.html").is_file());
        assert!(dest.join("js/app.js").is_file());
    }

    #[test]
    fn rejects_zip_slip_and_missing_html() {
        let dir = tempdir().unwrap();
        let evil = build_zip(&[("../escape.txt", b"nope"), ("index.html", b"hi")]);
        assert!(store_game_bundle("evil.zip", &evil, &dir.path().join("g3")).is_err());

        let no_html = build_zip(&[("readme.txt", b"hello")]);
        assert!(store_game_bundle("nohtml.zip", &no_html, &dir.path().join("g4")).is_err());
    }

    #[test]
    fn slug_handles_unicode_titles() {
        let s = make_slug("霓虹漂移 Neon Drift!");
        assert!(s.starts_with("neon-drift-"));
        let zh = make_slug("纯中文小游戏");
        assert!(zh.starts_with("game-"));
    }
}
