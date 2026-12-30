use std::{
    collections::HashSet,
    fs,
    io::{self, BufReader, BufWriter, Read, Seek, Write},
    path::{Component, Path, PathBuf},
    time::Instant,
};

use async_compression::{Level, tokio::bufread::GzipEncoder};
use chrono::{DateTime, Utc};
use flate2::read::MultiGzDecoder;
use poem::{
    Body, Request, Response, handler,
    http::{HeaderValue, StatusCode, header},
    web::{Data, Field, Json, Multipart, Path as PathParam, Query, cookie::CookieJar},
};
use rmcp::schemars::{self, JsonSchema};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, PgConnection, PgPool, Postgres, QueryBuilder};
use tempfile::NamedTempFile;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use uuid::Uuid;
use zip::ZipArchive;

use crate::{
    auth::{current_user_opt, require_user},
    error::{AppError, AppResult},
    mcp_tokens::bearer_owner,
    state::AppState,
};

// Limit expansion of compressed inputs only. Larger HTML goes over the wire as-is.
const MAX_UNCOMPRESSED_BYTES: u64 = 120 * 1024 * 1024;
const MAX_ZIP_FILES: usize = 1000;
const MAX_SLUG_LEN: usize = 60;
const MAX_GAME_TAGS: usize = 3;
const COPY_BUFFER_BYTES: usize = 128 * 1024;
const UPLOAD_PREFIX: &str = ".games-hub-upload-";
const UPLOAD_SUFFIX_LEN: usize = 24;
const IMMUTABLE_ASSET: &str = "public, max-age=31536000, immutable";
// Bump when the injected script changes. Keep old, immutable raw URLs untouched.
pub(crate) const RUNTIME_PREFIX: &str = "r5-";
const RUNTIME_V1: &str = concat!("<script>", include_str!("play-runtime-v2.js"), "</script>");
const RUNTIME: &str = concat!(
    "<script>",
    include_str!("play-runtime.js"),
    include_str!("play-asset-cache.js"),
    include_str!("play-diagnostics.js"),
    "</script>"
);
const RUNTIME_V4: &str = concat!(
    "<script>",
    include_str!("play-runtime.js"),
    include_str!("play-diagnostics.js"),
    "</script>"
);
const RUNTIME_V3: &str = concat!(
    "<script>",
    include_str!("play-runtime-v3.js"),
    include_str!("play-diagnostics.js"),
    "</script>"
);
const RUNTIME_V2: &str = concat!(
    "<script>",
    include_str!("play-runtime-v2.js"),
    include_str!("play-diagnostics.js"),
    "</script>"
);

pub(crate) const AI_SLOP_CATEGORY: &str = "AI-Slop";
const ALLOWED_CATEGORIES: &[&str] = &[
    "arcade",
    "action",
    "puzzle",
    "strategy",
    "rpg",
    "3d",
    "rhythm",
    "casual",
    "other",
    AI_SLOP_CATEGORY,
];

pub fn default_space_tags() -> Vec<String> {
    vec!["normal".to_owned()]
}

pub fn parse_space_tags(raw: &str) -> AppResult<Vec<String>> {
    let mut has_restricted = false;
    let mut has_nsfw = false;
    let mut has_normal = false;

    for token in raw.split([',', '，', ' ', ';']).map(str::trim) {
        if token.is_empty() {
            continue;
        }
        match token.to_ascii_lowercase().as_str() {
            "normal" => has_normal = true,
            "restricted" => has_restricted = true,
            "nsfw" | "r18" => has_nsfw = true,
            _ => {
                return Err(AppError::bad_request(
                    "无效的空间标签，仅支持 normal、restricted、nsfw",
                ));
            }
        }
    }

    if has_normal && (has_restricted || has_nsfw) {
        return Err(AppError::bad_request(
            "normal 与 restricted / nsfw 互斥，不能同时选择",
        ));
    }

    let mut out = Vec::new();
    if has_restricted {
        out.push("restricted".to_owned());
    }
    if has_nsfw {
        out.push("nsfw".to_owned());
    }
    if out.is_empty() {
        out.push("normal".to_owned());
    }
    Ok(out)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, sqlx::Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
pub enum GameStatus {
    Draft,
    Published,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct GameItem {
    pub id: Uuid,
    pub slug: String,
    pub title: String,
    pub summary: String,
    pub kind: Option<String>,
    pub category: String,
    pub tags: Vec<String>,
    pub event_only: bool,
    pub submission_event_id: Option<Uuid>,
    pub event_tags: serde_json::Value,
    pub space_tags: Vec<String>,
    pub cover_file: Option<String>,
    pub entry_file: Option<String>,
    pub status: GameStatus,
    #[serde(skip)]
    pub bundle_id: Option<Uuid>,
    #[serde(skip)]
    pub windows_bundle_id: Option<Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub windows_entry_file: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub windows_size_bytes: Option<i64>,
    pub has_android: bool,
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

impl GameItem {
    fn play_url(&self) -> Option<String> {
        if self.status == GameStatus::Draft || self.kind.as_deref() == Some("windows_exe") {
            return None;
        }
        let id = self.bundle_id?;
        let entry = self.entry_file.as_deref()?;
        let entry = url::form_urlencoded::byte_serialize(entry.as_bytes())
            .collect::<String>()
            .replace('+', "%20");
        // The versioned directory also covers multi-page games using relative links.
        Some(format!("/play-files/{RUNTIME_PREFIX}{id}/{entry}"))
    }

    fn cover_url(&self) -> Option<String> {
        cover_url(self.id, self.status, self.cover_file.as_deref())
    }
}

fn cover_url(id: Uuid, status: GameStatus, file: Option<&str>) -> Option<String> {
    let file = file?;
    Some(match status {
        GameStatus::Draft => format!("/api/my-games/{id}/cover/{file}"),
        GameStatus::Published => format!("/covers/{file}"),
    })
}

#[derive(Debug, Serialize)]
pub struct GameDetail {
    #[serde(flatten)]
    pub item: GameItem,
    pub showcase: crate::showcase::Showcase,
    pub description: String,
    pub play_url: Option<String>,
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
    pub play_url: Option<String>,
    pub cover_url: Option<String>,
}

impl From<GameItem> for GameCardResp {
    fn from(item: GameItem) -> Self {
        let play_url = item.play_url();
        let cover_url = item.cover_url();
        Self {
            item,
            play_url,
            cover_url,
        }
    }
}

#[derive(Debug, Serialize, FromRow, JsonSchema)]
struct MyGame {
    #[schemars(with = "String")]
    id: Uuid,
    slug: String,
    title: String,
    status: GameStatus,
    kind: Option<String>,
    category: String,
    space_tags: Vec<String>,
    event_only: bool,
    #[schemars(with = "Option<String>")]
    submission_event_id: Option<Uuid>,
    #[schemars(with = "String")]
    updated_at: DateTime<Utc>,
    #[serde(skip)]
    cover_file: Option<String>,
}

#[derive(Debug, Serialize, JsonSchema)]
pub struct MyGameCard {
    #[serde(flatten)]
    game: MyGame,
    cover_url: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub struct ListGamesQuery {
    pub q: Option<String>,
    pub kind: Option<String>,
    pub category: Option<String>,
    pub tag: Option<String>,
    pub space: Option<String>,
    pub space_tag: Option<String>,
    pub author: Option<String>,
    pub sort: Option<String>,
    pub following: Option<bool>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

#[derive(Debug, Serialize)]
pub struct PlayResp {
    pub play_count: i64,
    pub runtime_ticket: Option<Uuid>,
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

fn validate_slug(raw: &str) -> AppResult<&str> {
    let slug = raw.trim();
    if slug.is_empty()
        || slug.len() > MAX_SLUG_LEN
        || slug.split('-').any(|part| {
            part.is_empty()
                || !part
                    .bytes()
                    .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit())
        })
    {
        return Err(AppError::bad_request(
            "URL must be 1-60 lowercase letters, digits, or words separated by hyphens",
        ));
    }
    Ok(slug)
}

fn canonical_category(raw: &str) -> Option<&'static str> {
    let trimmed = raw.trim();
    ALLOWED_CATEGORIES
        .iter()
        .copied()
        .find(|category| category.eq_ignore_ascii_case(trimmed))
}

fn parse_tags(raw: &str, previous: &[String]) -> Result<Vec<String>, AppError> {
    let mut seen = HashSet::new();
    let tags: Vec<_> = raw
        .split([',', '，', '#'])
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty() && s.chars().count() <= 20)
        .filter(|s| seen.insert(s.clone()))
        .take(MAX_GAME_TAGS.max(previous.len()) + 1)
        .collect();
    // Author metadata edits can resubmit the existing tags of older works.
    if tags.len() > MAX_GAME_TAGS && tags.as_slice() != previous {
        return Err(AppError::bad_request(format!(
            "每款作品最多填写 {MAX_GAME_TAGS} 个标签"
        )));
    }
    Ok(tags)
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

#[derive(Debug)]
pub(crate) struct StoredBundle {
    pub kind: String,
    pub entry_file: String,
    pub file_size_bytes: i64,
}

pub(crate) fn game_extension(filename: &str) -> String {
    Path::new(filename)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
}

// Stage in the destination filesystem. Dropping the form discards partial uploads.
pub(crate) struct UploadFile {
    file: NamedTempFile,
    bytes: u64,
}

impl UploadFile {
    fn create(dir: &Path) -> io::Result<NamedTempFile> {
        tempfile::Builder::new()
            .prefix(UPLOAD_PREFIX)
            .rand_bytes(UPLOAD_SUFFIX_LEN)
            .tempfile_in(dir)
    }

    pub(crate) fn from_bytes(dir: &Path, data: &[u8]) -> io::Result<Self> {
        let mut file = Self::create(dir)?;
        file.write_all(data)?;
        Ok(Self {
            file,
            bytes: data.len() as u64,
        })
    }

    fn persist(self, path: PathBuf) -> io::Result<()> {
        self.file.persist(path).map_err(|err| err.error)?;
        Ok(())
    }
}

// A process crash bypasses NamedTempFile's normal cleanup.
pub(crate) async fn clean_partial_uploads(
    dir: &Path,
    grace: std::time::Duration,
) -> io::Result<()> {
    let mut entries = tokio::fs::read_dir(dir).await?;
    while let Some(entry) = entries.next_entry().await? {
        let name = entry.file_name();
        let Some(suffix) = name.to_str().and_then(|s| s.strip_prefix(UPLOAD_PREFIX)) else {
            continue;
        };
        if suffix.len() != UPLOAD_SUFFIX_LEN || !suffix.bytes().all(|c| c.is_ascii_alphanumeric()) {
            continue;
        }
        let Ok(meta) = entry.metadata().await else {
            continue;
        };
        let age = meta.modified().ok().and_then(|t| t.elapsed().ok());
        if !meta.is_file() || age.is_none_or(|age| age < grace) {
            continue;
        }
        if let Err(err) = tokio::fs::remove_file(entry.path()).await
            && err.kind() != io::ErrorKind::NotFound
        {
            tracing::warn!(event = "partial_upload_cleanup_failed", %err);
        }
    }
    Ok(())
}

pub(crate) enum GameUpload {
    Html(UploadFile),
    GzipHtml(UploadFile),
    Zip(UploadFile),
    Exe(UploadFile),
}

impl GameUpload {
    fn wire_size(&self) -> (&'static str, u64) {
        match self {
            Self::Html(upload) => ("html", upload.bytes),
            Self::GzipHtml(upload) => ("html_gzip", upload.bytes),
            Self::Exe(upload) => ("exe", upload.bytes),
            Self::Zip(upload) => ("zip", upload.bytes),
        }
    }
}

/// Validates and stores an uploaded game bundle into `dest_dir`.
pub(crate) fn store_game_bundle(upload: GameUpload, dest_dir: &Path) -> AppResult<StoredBundle> {
    let parent = dest_dir
        .parent()
        .ok_or_else(|| AppError::internal("invalid game destination dir"))?;
    fs::create_dir_all(parent)?;
    let tmp_dir = parent.join(format!(".tmp-{}", Uuid::new_v4().simple()));
    fs::create_dir_all(&tmp_dir)?;

    let res = match upload {
        GameUpload::Html(upload) => store_html(&tmp_dir, upload),
        GameUpload::GzipHtml(upload) => store_gzip_html(&tmp_dir, upload.file),
        GameUpload::Exe(upload) => store_exe(&tmp_dir, upload),
        GameUpload::Zip(upload) => extract_zip_bundle(upload.file, upload.bytes, &tmp_dir),
    };

    let result = res.and_then(|bundle| {
        fs::rename(&tmp_dir, dest_dir)?;
        Ok(bundle)
    });
    if result.is_err() {
        let _ = fs::remove_dir_all(&tmp_dir);
    }
    result
}

// Accept a single Windows application, never unpack or execute it on the server.
fn store_exe(dir: &Path, mut upload: UploadFile) -> AppResult<StoredBundle> {
    use sha2::{Digest, Sha256};
    let bytes = upload.bytes;
    let file = upload.file.as_file_mut();
    let invalid = || AppError::bad_request("请选择完整的 Windows EXE 游戏文件，不能上传 DLL");
    file.rewind()?;
    let mut dos = [0; 64];
    file.read_exact(&mut dos).map_err(|_| invalid())?;
    let offset = u32::from_le_bytes(dos[60..].try_into().unwrap()) as u64;
    if !dos.starts_with(b"MZ")
        || offset < 64
        || offset + 96 > bytes
        || file.metadata()?.len() != bytes
    {
        return Err(invalid());
    }
    file.seek(io::SeekFrom::Start(offset))?;
    let mut header = [0; 96];
    file.read_exact(&mut header).map_err(|_| invalid())?;
    let word = |i: usize| u16::from_le_bytes([header[i], header[i + 1]]);
    let sections = word(6);
    let optional = word(20);
    if !header.starts_with(b"PE\0\0")
        || !(1..=96).contains(&sections)
        || word(22) & 0x2002 != 2
        || !matches!(
            (word(4), word(24)),
            (0x14c, 0x10b) | (0x8664 | 0xaa64, 0x20b)
        )
        || optional < 72
        || offset + 24 + u64::from(optional) + 40 * u64::from(sections) > bytes
        || !matches!(word(92), 2 | 3)
    {
        return Err(invalid());
    }
    file.rewind()?;
    let mut sha = Sha256::new();
    io::copy(file, &mut sha)?;
    let entry_file = format!("{}.exe", hex::encode(sha.finalize()));
    upload.persist(dir.join(&entry_file))?;
    Ok(StoredBundle {
        kind: "windows_exe".into(),
        entry_file,
        file_size_bytes: bytes as i64,
    })
}

#[handler]
pub async fn download_exe(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    PathParam((id, sha)): PathParam<(Uuid, String)>,
) -> AppResult<Response> {
    let user = require_user(state, jar).await?;
    let missing = || AppError::not_found("该版本已下架或更新，请刷新游戏库");
    if sha.len() != 64 || !sha.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(missing());
    }
    let name = format!("{sha}.exe");
    let (bundle, size): (Uuid, i64) = sqlx::query_as(
        "SELECT bundle_id, file_size_bytes FROM available_games
        WHERE id = $1 AND status = 'published' AND kind = 'windows_exe' AND entry_file = $2
          AND ($3 OR 'normal' = ANY(space_tags))
        UNION ALL
        SELECT windows_bundle_id, windows_size_bytes FROM available_games
        WHERE id = $1 AND status = 'published' AND windows_entry_file = $2
          AND ($3 OR 'normal' = ANY(space_tags))",
    )
    .bind(id)
    .bind(&name)
    .bind(user.can_access_private_space)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(missing)?;
    let (file, len) = open_asset(&state.games_dir().join(bundle.to_string()).join(name)).await?;
    if size != len as i64 {
        return Err(missing());
    }
    Ok(Response::builder()
        .header(header::CONTENT_TYPE, "application/octet-stream")
        .header(
            header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"games-hub-{}.exe\"", &sha[..12]),
        )
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::CACHE_CONTROL, "private, no-store")
        .header(
            header::CONTENT_SECURITY_POLICY,
            "default-src 'none'; sandbox",
        )
        .header(header::CONTENT_LENGTH, len)
        .body(Body::from_async_read(tokio::io::BufReader::with_capacity(
            COPY_BUFFER_BYTES,
            file,
        ))))
}

fn html_bundle(bytes: u64) -> StoredBundle {
    StoredBundle {
        kind: "single_html".to_owned(),
        entry_file: "index.html".to_owned(),
        file_size_bytes: bytes as i64,
    }
}

fn store_html(dir: &Path, upload: UploadFile) -> AppResult<StoredBundle> {
    let bytes = upload.bytes;
    if bytes == 0 {
        return Err(AppError::bad_request("HTML file must not be empty"));
    }
    upload.persist(dir.join("index.html"))?;
    Ok(html_bundle(bytes))
}

fn store_gzip_html(dir: &Path, mut compressed: NamedTempFile) -> AppResult<StoredBundle> {
    compressed.rewind()?;
    let mut input = MultiGzDecoder::new(compressed).take(MAX_UNCOMPRESSED_BYTES + 1);
    let mut output = fs::File::create(dir.join("index.html"))?;
    let mut buffer = vec![0; COPY_BUFFER_BYTES];
    let mut bytes = 0;
    loop {
        let read = input
            .read(&mut buffer)
            .map_err(|_| AppError::bad_request("invalid gzip HTML file"))?;
        if read == 0 {
            break;
        }
        bytes += read as u64;
        if bytes > MAX_UNCOMPRESSED_BYTES {
            return Err(AppError::bad_request(
                "解压后的 HTML 超过 120 MiB，请直接上传 HTML 原件",
            ));
        }
        output.write_all(&buffer[..read])?;
    }
    if bytes == 0 {
        return Err(AppError::bad_request("HTML file must not be empty"));
    }
    Ok(html_bundle(bytes))
}

fn extract_zip_bundle(
    mut input: impl Read + Seek,
    bytes: u64,
    tmp_dir: &Path,
) -> AppResult<StoredBundle> {
    if bytes == 0 {
        return Err(AppError::bad_request("ZIP archive must not be empty"));
    }
    input.rewind()?;
    let mut archive = ZipArchive::new(BufReader::with_capacity(COPY_BUFFER_BYTES, input))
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
    let mut index_html = None;
    let mut created_dirs = HashSet::new();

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
                index_html = Some(name.to_owned());
            } else if lower.ends_with(".html") || lower.ends_with(".htm") {
                root_html_files.push(name.to_owned());
            }
        }

        let target = tmp_dir.join(&final_rel);
        if let Some(parent) = target.parent()
            && !created_dirs.contains(parent)
        {
            fs::create_dir_all(parent)?;
            created_dirs.insert(parent.to_path_buf());
        }

        let mut entry = archive
            .by_index(idx)
            .map_err(|_| AppError::bad_request("corrupted ZIP entry"))?;
        let mut out = BufWriter::with_capacity(COPY_BUFFER_BYTES, fs::File::create(&target)?);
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
        out.flush()?;
    }

    let entry_file = if let Some(index_html) = index_html {
        index_html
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
    upload: UploadFile,
    covers_dir: &Path,
    game_id: Uuid,
) -> AppResult<String> {
    if upload.bytes == 0 {
        return Err(AppError::bad_request("cover image must not be empty"));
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
        "{}-{}.{safe_ext}",
        game_id.simple(),
        Uuid::new_v4().simple()
    );
    upload.persist(covers_dir.join(&cover_name))?;
    Ok(cover_name)
}

#[handler]
pub async fn list_games(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    Query(query): Query<ListGamesQuery>,
) -> AppResult<Json<GamesListResp>> {
    let viewer = current_user_opt(state, jar).await?;
    let viewer_id = viewer.as_ref().map(|user| user.id);
    let can_access_private_space = viewer
        .as_ref()
        .is_some_and(|user| user.can_access_private_space);
    query_games(&state.db, query, viewer_id, can_access_private_space)
        .await
        .map(Json)
}

/// Lists published games using the catalogue filters and optional viewer context.
pub(crate) async fn query_games(
    db: &PgPool,
    query: ListGamesQuery,
    viewer_id: Option<Uuid>,
    can_access_private_space: bool,
) -> AppResult<GamesListResp> {
    let limit = query.limit.unwrap_or(24).clamp(1, 60);
    let offset = query.offset.unwrap_or(0).max(0);

    if query.following == Some(true) && viewer_id.is_none() {
        return Ok(GamesListResp {
            items: Vec::new(),
            total: 0,
        });
    }

    let requested_space = query
        .space
        .as_deref()
        .map(str::trim)
        .unwrap_or("surface")
        .to_ascii_lowercase();
    let effective_space = if can_access_private_space {
        match requested_space.as_str() {
            "private" => "private",
            "all" => "all",
            _ => "surface",
        }
    } else {
        "surface"
    };

    let push_filters = |qb: &mut QueryBuilder<'_, Postgres>| {
        qb.push(" WHERE g.status = 'published' AND NOT g.event_only");
        match effective_space {
            "private" => {
                qb.push(" AND NOT ('normal' = ANY(g.space_tags))");
            }
            "all" => {}
            _ => {
                qb.push(" AND 'normal' = ANY(g.space_tags)");
            }
        }
        if can_access_private_space && let Some(ref st) = query.space_tag {
            let normalized = st.trim().to_ascii_lowercase();
            let mapped = if normalized == "r18" {
                "nsfw"
            } else {
                normalized.as_str()
            };
            if matches!(mapped, "normal" | "restricted" | "nsfw") {
                qb.push(" AND ")
                    .push_bind(mapped.to_owned())
                    .push(" = ANY(g.space_tags)");
            }
        }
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
        if query.kind.as_deref() == Some("windows_exe") {
            qb.push(" AND (g.kind = 'windows_exe' OR g.windows_bundle_id IS NOT NULL)");
        } else if let Some(ref kind) = query.kind
            && matches!(kind.as_str(), "single_html" | "zip_bundle")
        {
            qb.push(" AND g.kind = ").push_bind(kind.clone());
        }
        if let Some(cat) = query.category.as_deref().map(str::trim)
            && !cat.is_empty()
            && !cat.eq_ignore_ascii_case("all")
        {
            qb.push(" AND g.category = ")
                .push_bind(canonical_category(cat).unwrap_or(cat).to_owned());
        } else {
            // The main catalogue and its count exclude the opt-in prototype section.
            qb.push(" AND g.category <> ").push_bind(AI_SLOP_CATEGORY);
        }
        if let Some(ref tag) = query.tag {
            let t = tag.trim().to_ascii_lowercase();
            if !t.is_empty() {
                qb.push(" AND (")
                    .push_bind(t.clone())
                    .push(
                        " = ANY(g.tags) OR EXISTS (
                    SELECT 1 FROM event_participants ep JOIN events e ON ep.event_id=e.id
                    WHERE ep.game_id=g.id AND e.published AND lower(e.title)=",
                    )
                    .push_bind(t)
                    .push("))");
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
    let total: i64 = count_qb.build_query_scalar().fetch_one(db).await?;

    let mut qb = QueryBuilder::<Postgres>::new(
        "SELECT
            g.id, g.slug, g.title, g.summary, g.kind, g.category, g.tags, g.space_tags, g.event_only, NULL::uuid AS submission_event_id,
            COALESCE((SELECT tags FROM game_event_tags WHERE game_id=g.id),'[]'::jsonb) AS event_tags,
            g.windows_bundle_id, g.windows_entry_file, g.windows_size_bytes,
            (g.showcase->'android'->>'file') IS NOT NULL AS has_android,
            g.cover_file, g.entry_file, g.file_size_bytes, g.play_count, g.status, g.bundle_id,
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

    let rows: Vec<GameItem> = qb.build_query_as().fetch_all(db).await?;
    Ok(GamesListResp {
        items: rows.into_iter().map(GameCardResp::from).collect(),
        total,
    })
}

#[derive(Clone, Copy)]
pub(crate) enum GameKey<'a> {
    Id(Uuid),
    Slug(&'a str),
}

enum GameAccess {
    Public { can_access_private_space: bool },
    Owner,
    Edit,
}

async fn fetch_game_detail(
    conn: &mut PgConnection,
    key: GameKey<'_>,
    viewer_id: Option<Uuid>,
    access: GameAccess,
) -> AppResult<GameDetail> {
    #[derive(FromRow)]
    struct DetailRow {
        #[sqlx(flatten)]
        item: GameItem,
        #[sqlx(json)]
        showcase: crate::showcase::Showcase,
        description: String,
        author_bio: String,
        author_follower_count: i64,
        author_followed_by_me: bool,
    }

    let (id, slug) = match key {
        GameKey::Id(id) => (Some(id), None),
        GameKey::Slug(slug) => (None, Some(slug)),
    };
    let source = if matches!(access, GameAccess::Public { .. }) {
        "available_games"
    } else {
        "games"
    };
    let visibility = match access {
        GameAccess::Public {
            can_access_private_space: true,
        } => "AND g.status = 'published'",
        GameAccess::Public {
            can_access_private_space: false,
        } => "AND g.status = 'published' AND 'normal' = ANY(g.space_tags)",
        GameAccess::Owner => "AND g.author_id = $3",
        GameAccess::Edit => "AND (g.status = 'published' OR g.author_id = $3) FOR UPDATE OF g",
    };
    let sql = format!(
        "SELECT
            g.id, g.slug, g.title, g.summary, g.description, g.kind, g.category, g.tags, g.space_tags, g.event_only, g.submission_event_id,
            COALESCE((SELECT tags FROM game_event_tags WHERE game_id=g.id),'[]'::jsonb) AS event_tags,
            g.windows_bundle_id, g.windows_entry_file, g.windows_size_bytes, g.showcase,
            (g.showcase->'android'->>'file') IS NOT NULL AS has_android,
            g.cover_file, g.entry_file, g.file_size_bytes, g.play_count, g.status, g.bundle_id,
            (SELECT COUNT(*) FROM game_likes gl WHERE gl.game_id = g.id) AS like_count,
            (SELECT COUNT(*) FROM comments c WHERE c.game_id = g.id) AS comment_count,
            EXISTS (SELECT 1 FROM game_likes gl WHERE gl.game_id = g.id AND gl.user_id = $3)
                AS liked_by_me,
            g.created_at, g.updated_at,
            u.id AS author_id, u.username AS author_username,
            u.display_name AS author_display_name, u.avatar_hue AS author_avatar_hue, u.avatar_version AS author_avatar_version,
            u.bio AS author_bio,
            (SELECT COUNT(*) FROM follows f WHERE f.followee_id = u.id) AS author_follower_count,
            EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = $3 AND f.followee_id = u.id)
                AS author_followed_by_me
         FROM {source} g
         JOIN users u ON u.id = g.author_id
         WHERE (g.id = $1 OR g.slug = $2) {visibility}",
    );
    let mut row = sqlx::query_as::<_, DetailRow>(&sql)
        .bind(id)
        .bind(slug)
        .bind(viewer_id)
        .fetch_optional(conn)
        .await?
        .ok_or_else(|| AppError::not_found("game not found"))?;

    if matches!(access, GameAccess::Public { .. }) {
        row.item.submission_event_id = None;
    }
    let play_url = row.item.play_url();
    let cover_url = row.item.cover_url();
    Ok(GameDetail {
        item: row.item,
        showcase: row.showcase,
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
    let viewer = current_user_opt(state, jar).await?;
    let viewer_id = viewer.as_ref().map(|u| u.id);
    let can_access_private_space = viewer.as_ref().is_some_and(|u| u.can_access_private_space);
    fetch_public_game(&state.db, &slug, viewer_id, can_access_private_space)
        .await
        .map(Json)
}

/// Loads published game details using the same visibility rules as the public catalogue.
pub(crate) async fn fetch_public_game(
    db: &PgPool,
    slug: &str,
    viewer_id: Option<Uuid>,
    can_access_private_space: bool,
) -> AppResult<GameDetail> {
    let mut conn = db.acquire().await?;
    fetch_game_detail(
        &mut conn,
        GameKey::Slug(slug),
        viewer_id,
        GameAccess::Public {
            can_access_private_space,
        },
    )
    .await
}

#[handler]
pub async fn list_my_games(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
) -> AppResult<Json<Vec<MyGameCard>>> {
    let user = require_user(state, jar).await?;
    fetch_my_games(&state.db, user.id).await.map(Json)
}

pub(crate) async fn fetch_my_games(db: &PgPool, owner: Uuid) -> AppResult<Vec<MyGameCard>> {
    let games = sqlx::query_as::<_, MyGame>(
        "SELECT id, slug, title, status, kind, category, space_tags, event_only, submission_event_id, updated_at, cover_file
         FROM games WHERE author_id = $1 ORDER BY updated_at DESC, id",
    )
    .bind(owner)
    .fetch_all(db)
    .await?;
    Ok(games
        .into_iter()
        .map(|game| MyGameCard {
            cover_url: cover_url(game.id, game.status, game.cover_file.as_deref()),
            game,
        })
        .collect())
}

#[handler]
pub async fn get_my_game(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    PathParam(id): PathParam<Uuid>,
) -> AppResult<Json<GameDetail>> {
    let user = require_user(state, jar).await?;
    fetch_my_game(&state.db, user.id, id).await.map(Json)
}

pub(crate) async fn fetch_my_game(db: &PgPool, owner: Uuid, id: Uuid) -> AppResult<GameDetail> {
    let mut conn = db.acquire().await?;
    fetch_game_detail(&mut conn, GameKey::Id(id), Some(owner), GameAccess::Owner).await
}

#[derive(Default)]
pub(crate) struct ParsedGameForm {
    pub event_id: Option<Uuid>,
    pub event_kind: Option<String>,
    pub title: Option<String>,
    pub slug: Option<String>,
    pub status: Option<GameStatus>,
    pub remove_cover: bool,
    pub summary: Option<String>,
    pub description: Option<String>,
    pub category: Option<String>,
    pub tags: Option<String>,
    pub space_tags: Option<String>,
    pub game_file: Option<GameUpload>,
    pub windows_file: Option<GameUpload>,
    pub remove_windows: bool,
    pub showcase: crate::showcase::Changes,
    pub cover_file: Option<(String, UploadFile)>,
}

fn upload_read_error(field: &'static str, received_bytes: u64, err: &io::Error) -> AppError {
    tracing::warn!(event = "game_upload_read_failed", field, received_bytes, error_kind = ?err.kind());
    AppError::bad_request("failed to read uploaded file")
}

pub(crate) async fn read_bounded_field(
    field: Field,
    name: &'static str,
    max_bytes: usize,
) -> AppResult<Vec<u8>> {
    let mut reader = field.into_async_read().take((max_bytes + 1) as u64);
    let mut buf = Vec::new();
    reader
        .read_to_end(&mut buf)
        .await
        .map_err(|err| upload_read_error(name, buf.len() as u64, &err))?;
    if buf.len() > max_bytes {
        return Err(AppError::bad_request("字段内容过长"));
    }
    Ok(buf)
}

async fn read_upload(field: Field, dir: PathBuf, name: &'static str) -> AppResult<UploadFile> {
    let (file, path) = tokio::task::spawn_blocking(move || UploadFile::create(&dir))
        .await
        .map_err(AppError::internal)??
        .into_parts();
    let mut file =
        tokio::io::BufWriter::with_capacity(COPY_BUFFER_BYTES, tokio::fs::File::from_std(file));
    let mut reader = field.into_async_read();
    let mut buffer = vec![0; COPY_BUFFER_BYTES];
    let mut bytes = 0;
    loop {
        let read = reader
            .read(&mut buffer)
            .await
            .map_err(|err| upload_read_error(name, bytes, &err))?;
        if read == 0 {
            break;
        }
        bytes += read as u64;
        file.write_all(&buffer[..read]).await?;
    }
    file.flush().await?;
    let file = file.into_inner().into_std().await;
    Ok(UploadFile {
        file: NamedTempFile::from_parts(file, path),
        bytes,
    })
}

async fn parse_game_multipart(
    mut multipart: Multipart,
    state: &AppState,
) -> AppResult<ParsedGameForm> {
    let started = Instant::now();
    let mut form = ParsedGameForm::default();

    while let Some(field) = multipart.next_field().await.map_err(|_| {
        tracing::warn!(
            event = "game_upload_multipart_failed",
            elapsed_ms = started.elapsed().as_millis()
        );
        AppError::bad_request("invalid multipart payload")
    })? {
        let name = field.name().unwrap_or("").to_owned();
        match name.as_str() {
            "release_version" | "release_notes" | "requirements" | "android_file"
            | "trailer_file" | "screenshot_file" | "remove_android" | "remove_trailer"
            | "remove_screenshot" => {
                form.showcase.read(state, &name, field).await?;
            }
            "event_kind" => {
                form.event_kind = Some(
                    String::from_utf8(read_bounded_field(field, "event_kind", 16).await?)
                        .map_err(|_| AppError::bad_request("活动类型无效"))?,
                );
            }
            "event_id" => {
                let bytes = read_bounded_field(field, "event_id", 36).await?;
                form.event_id = Some(
                    std::str::from_utf8(&bytes)
                        .ok()
                        .and_then(|raw| Uuid::parse_str(raw).ok())
                        .ok_or_else(|| AppError::bad_request("活动编号无效"))?,
                );
            }
            "title" => form.title = Some(field.text().await.unwrap_or_default()),
            "slug" => form.slug = Some(field.text().await.unwrap_or_default()),
            "status" => {
                form.status = Some(match field.text().await.as_deref() {
                    Ok("draft") => GameStatus::Draft,
                    Ok("published") => GameStatus::Published,
                    _ => return Err(AppError::bad_request("invalid game status")),
                });
            }
            "remove_cover" => {
                form.remove_cover = matches!(field.text().await.as_deref(), Ok("true"));
            }
            "summary" => form.summary = Some(field.text().await.unwrap_or_default()),
            "description" => form.description = Some(field.text().await.unwrap_or_default()),
            "category" => form.category = Some(field.text().await.unwrap_or_default()),
            "tags" => form.tags = Some(field.text().await.unwrap_or_default()),
            "space_tags" => form.space_tags = Some(field.text().await.unwrap_or_default()),
            "remove_windows" => {
                form.remove_windows = matches!(field.text().await.as_deref(), Ok("true"));
            }
            "windows_file" => {
                let filename = field.file_name().unwrap_or_default();
                if !filename.is_empty() {
                    if game_extension(filename) != "exe" || form.windows_file.is_some() {
                        return Err(AppError::bad_request("请仅上传一个 Windows EXE 附件"));
                    }
                    form.windows_file = Some(GameUpload::Exe(
                        read_upload(field, state.games_dir(), "windows_file").await?,
                    ));
                }
            }
            "game_file" => {
                let filename = field.file_name().unwrap_or("index.html");
                if !filename.is_empty() {
                    let kind = match game_extension(filename).as_str() {
                        "html" | "htm" => GameUpload::Html,
                        "zip" => GameUpload::Zip,
                        "exe" => GameUpload::Exe,
                        _ => {
                            return Err(AppError::bad_request(
                                "only .html, .htm, .zip or .exe game packages are supported",
                            ));
                        }
                    };
                    form.game_file = Some(kind(
                        read_upload(field, state.games_dir(), "game_file").await?,
                    ));
                }
            }
            "game_html_gzip" => {
                form.game_file = Some(GameUpload::GzipHtml(
                    read_upload(field, state.games_dir(), "game_html_gzip").await?,
                ));
            }
            "cover_file" => {
                let filename = field.file_name().unwrap_or("cover.png").to_owned();
                if !filename.is_empty() {
                    let upload = read_upload(field, state.covers_dir(), "cover").await?;
                    form.cover_file = Some((filename, upload));
                }
            }
            _ => {}
        }
    }
    let (format, game_bytes) = form
        .game_file
        .as_ref()
        .map_or(("none", 0), GameUpload::wire_size);
    let cover_bytes = form
        .cover_file
        .as_ref()
        .map_or(0, |(_, upload)| upload.bytes);
    tracing::info!(
        event = "game_upload_received",
        format,
        game_bytes,
        cover_bytes,
        elapsed_ms = started.elapsed().as_millis()
    );
    Ok(form)
}

#[handler]
pub async fn upload_game(
    Data(state): Data<&AppState>,
    asset_cache: Option<Data<&std::sync::Arc<crate::asset_cache::AssetCache>>>,
    jar: &CookieJar,
    req: &Request,
    multipart: Multipart,
) -> AppResult<Json<GameDetail>> {
    let author_id = game_write_owner(state, jar, req).await?;
    let form = parse_game_multipart(multipart, state).await?;
    let saved = save_game(state, author_id, None, form).await?;
    if let Some(Data(ac)) = asset_cache {
        ac.invalidate_game(saved.item.id);
        if let Some(cover) = saved.item.cover_file.as_deref() {
            ac.invalidate_cover(cover);
        }
    }
    Ok(Json(saved))
}

#[handler]
pub async fn update_game(
    Data(state): Data<&AppState>,
    asset_cache: Option<Data<&std::sync::Arc<crate::asset_cache::AssetCache>>>,
    jar: &CookieJar,
    PathParam(slug): PathParam<String>,
    multipart: Multipart,
) -> AppResult<Json<GameDetail>> {
    let user = require_user(state, jar).await?;
    let form = parse_game_multipart(multipart, state).await?;
    let saved = save_game(state, user.id, Some(GameKey::Slug(&slug)), form).await?;
    if let Some(Data(ac)) = asset_cache {
        ac.invalidate_game(saved.item.id);
        if let Some(cover) = saved.item.cover_file.as_deref() {
            ac.invalidate_cover(cover);
        }
    }
    Ok(Json(saved))
}

#[handler]
pub async fn update_my_game(
    Data(state): Data<&AppState>,
    asset_cache: Option<Data<&std::sync::Arc<crate::asset_cache::AssetCache>>>,
    jar: &CookieJar,
    req: &Request,
    PathParam(id): PathParam<Uuid>,
    multipart: Multipart,
) -> AppResult<Json<GameDetail>> {
    let author_id = game_write_owner(state, jar, req).await?;
    let form = parse_game_multipart(multipart, state).await?;
    let saved = save_game(state, author_id, Some(GameKey::Id(id)), form).await?;
    if let Some(Data(ac)) = asset_cache {
        ac.invalidate_game(saved.item.id);
        if let Some(cover) = saved.item.cover_file.as_deref() {
            ac.invalidate_cover(cover);
        }
    }
    Ok(Json(saved))
}

async fn game_write_owner(state: &AppState, jar: &CookieJar, req: &Request) -> AppResult<Uuid> {
    match bearer_owner(&state.db, req).await? {
        Some(owner) => Ok(owner),
        None => Ok(require_user(state, jar).await?.id),
    }
}

pub(crate) async fn save_game(
    state: &AppState,
    author_id: Uuid,
    key: Option<GameKey<'_>>,
    mut form: ParsedGameForm,
) -> AppResult<GameDetail> {
    let started = Instant::now();
    let mut tx = state.db.begin().await?;
    let existing = if let Some(key) = key {
        let game = fetch_game_detail(&mut tx, key, Some(author_id), GameAccess::Edit).await?;
        if game.item.author_id != author_id {
            return Err(AppError::forbidden("only the creator can edit this game"));
        }
        Some(game)
    } else {
        None
    };
    let previous = existing.as_ref().map(|game| &game.item);
    let showcase = form
        .showcase
        .apply(existing.as_ref().map(|g| &g.showcase))?;

    let title = form
        .title
        .as_deref()
        .map(str::trim)
        .or_else(|| previous.map(|game| game.title.as_str()))
        .unwrap_or_default();
    if title.is_empty() || title.chars().count() > 80 {
        return Err(AppError::bad_request("title must be 1-80 characters"));
    }
    let summary = form
        .summary
        .as_deref()
        .map(str::trim)
        .or_else(|| previous.map(|game| game.summary.as_str()))
        .unwrap_or_default();
    if summary.chars().count() > 200 {
        return Err(AppError::bad_request("summary max 200 characters"));
    }
    let description = form
        .description
        .as_deref()
        .map(str::trim)
        .or_else(|| existing.as_ref().map(|game| game.description.as_str()))
        .unwrap_or_default();
    if description.chars().count() > 4000 {
        return Err(AppError::bad_request("description max 4000 characters"));
    }
    let category = form
        .category
        .as_deref()
        .map(|raw| canonical_category(raw).unwrap_or("arcade").to_owned())
        .or_else(|| previous.map(|game| game.category.clone()))
        .unwrap_or_else(|| "arcade".to_owned());
    let previous_tags = previous.map_or(&[][..], |game| game.tags.as_slice());
    let tags = match form.tags.as_deref() {
        Some(raw) => parse_tags(raw, previous_tags)?,
        None => previous_tags.to_vec(),
    };
    let space_tags = match form.space_tags.as_deref() {
        Some(raw) => parse_space_tags(raw)?,
        None => previous.map_or_else(default_space_tags, |game| game.space_tags.clone()),
    };
    let slug = match form.slug.as_deref().map(str::trim) {
        Some("") if existing.is_none() => make_slug(title),
        Some(slug) => validate_slug(slug)?.to_owned(),
        None => previous.map_or_else(|| make_slug(title), |game| game.slug.clone()),
    };
    let status = form
        .status
        .or_else(|| previous.map(|game| game.status))
        .unwrap_or(GameStatus::Published);
    let mut origin = previous.and_then(|g| g.submission_event_id);
    let mut event_only = previous.is_some_and(|g| g.event_only);
    if form.event_kind.is_some() && form.event_id.is_none() {
        return Err(AppError::bad_request("缺少活动编号"));
    }
    let target = form.event_id.or_else(|| {
        if event_only && status == GameStatus::Published {
            origin
        } else {
            None
        }
    });
    let upload = if let Some(event_id) = target {
        if space_tags != ["normal"] {
            return Err(AppError::bad_request("活动作品不能发布到里空间"));
        }
        let event = crate::events::Upload::prepare(&mut tx, event_id, author_id, previous).await?;
        if form.event_kind.as_deref().is_some_and(|kind| {
            kind != if event.event_only {
                "event"
            } else {
                "game_jam"
            }
        }) {
            return Err(AppError::conflict("活动类型已变更，请刷新核对作品可见范围"));
        }
        event_only = event.event_only;
        origin = Some(event_id);
        Some(event)
    } else {
        if event_only && status == GameStatus::Published {
            return Err(AppError::conflict("原活动已删除"));
        }
        None
    };
    let previous_bundle = previous.and_then(|game| game.bundle_id);
    let previous_windows = previous.and_then(|game| game.windows_bundle_id);
    if form.remove_windows && form.windows_file.is_some() {
        return Err(AppError::bad_request("不能同时上传和移除 Windows 附件"));
    }
    // A Windows-only submission remains a regular native game, including on drafts.
    if form.game_file.is_none()
        && form.windows_file.is_some()
        && (previous_bundle.is_none()
            || previous.is_some_and(|g| g.kind.as_deref() == Some("windows_exe")))
    {
        form.game_file = form.windows_file.take();
    }
    if matches!(form.game_file, Some(GameUpload::Exe(_)))
        && (form.windows_file.is_some() || (previous_windows.is_some() && !form.remove_windows))
    {
        return Err(AppError::bad_request(
            "发布独立 EXE 时请先移除网页版的 Windows 附件",
        ));
    }
    let previous_cover = previous.and_then(|game| game.cover_file.as_deref());
    if status == GameStatus::Published && previous_bundle.is_none() && form.game_file.is_none() {
        return Err(AppError::bad_request(
            "发布前请上传 HTML、ZIP 或 Windows EXE",
        ));
    }

    let id = previous.map_or_else(Uuid::new_v4, |game| game.id);
    let next_bundle = form.game_file.as_ref().map(|_| Uuid::new_v4());
    let mut kept_previous = false;
    if previous_bundle.is_some()
        && let Some(next) = next_bundle
    {
        kept_previous = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM game_bundle_versions WHERE game_id = $1)
                 OR EXISTS(SELECT 1 FROM github_game_publications WHERE game_id = $1)",
        )
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
        if kept_previous {
            crate::github_games::retire_current(&mut tx, id, next).await?;
        }
    }
    let remove_cover = form.remove_cover;
    let file_state = state.clone();
    let (new_bundle, new_cover, new_windows) = tokio::task::spawn_blocking(move || {
        let cover = form
            .cover_file
            .map(|(name, upload)| store_cover_image(&name, upload, &file_state.covers_dir(), id))
            .transpose()?;
        let bundle = form
            .game_file
            .zip(next_bundle)
            .map(|(upload, bundle_id)| {
                let dest = file_state.games_dir().join(bundle_id.to_string());
                store_game_bundle(upload, &dest).map(|bundle| (bundle_id, bundle))
            })
            .transpose();
        let stored = bundle.and_then(|primary| {
            let windows = form
                .windows_file
                .map(|upload| {
                    let id = Uuid::new_v4();
                    let dest = file_state.games_dir().join(id.to_string());
                    store_game_bundle(upload, &dest).map(|bundle| (id, bundle))
                })
                .transpose()?;
            Ok((primary, windows))
        });
        match stored {
            Ok((primary, windows)) => Ok((primary, cover, windows)),
            Err(err) => {
                if let Some(id) = next_bundle {
                    log_cleanup(
                        fs::remove_dir_all(file_state.games_dir().join(id.to_string())),
                        "unpublished game bundle",
                    );
                }
                if let Some(file) = &cover {
                    log_cleanup(fs::remove_file(file_state.covers_dir().join(file)), file);
                }
                Err(err)
            }
        }
    })
    .await
    .map_err(AppError::internal)??;

    let bundle_id = new_bundle.as_ref().map(|(id, _)| *id).or(previous_bundle);
    let (windows_id, windows_entry, windows_size) = match (&new_windows, previous) {
        (Some((id, bundle)), _) => (
            Some(*id),
            Some(bundle.entry_file.as_str()),
            Some(bundle.file_size_bytes),
        ),
        (None, Some(old)) if !form.remove_windows => (
            old.windows_bundle_id,
            old.windows_entry_file.as_deref(),
            old.windows_size_bytes,
        ),
        _ => (None, None, None),
    };
    let (kind, entry_file, size) = match new_bundle.as_ref() {
        Some((_, bundle)) => (
            Some(bundle.kind.as_str()),
            Some(bundle.entry_file.as_str()),
            bundle.file_size_bytes,
        ),
        None => previous.map_or((None, None, 0), |game| {
            (
                game.kind.as_deref(),
                game.entry_file.as_deref(),
                game.file_size_bytes,
            )
        }),
    };
    let cover_file = new_cover
        .as_deref()
        .or(if remove_cover { None } else { previous_cover });
    let write = sqlx::query(
        "INSERT INTO games (id, slug, author_id, title, summary, description, kind, category,
                            tags, space_tags, cover_file, entry_file, file_size_bytes, status, bundle_id,
                            windows_bundle_id, windows_entry_file, windows_size_bytes, showcase, updated_at, event_only, submission_event_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, clock_timestamp(), $20, $21)
         ON CONFLICT (id) DO UPDATE SET slug = EXCLUDED.slug, title = EXCLUDED.title,
             summary = EXCLUDED.summary, description = EXCLUDED.description, kind = EXCLUDED.kind,
             category = EXCLUDED.category, tags = EXCLUDED.tags, space_tags = EXCLUDED.space_tags,
             cover_file = EXCLUDED.cover_file,
             entry_file = EXCLUDED.entry_file, file_size_bytes = EXCLUDED.file_size_bytes,
             windows_bundle_id = EXCLUDED.windows_bundle_id, windows_entry_file = EXCLUDED.windows_entry_file,
             windows_size_bytes = EXCLUDED.windows_size_bytes,
             showcase = EXCLUDED.showcase, submission_event_id=EXCLUDED.submission_event_id,
             status = EXCLUDED.status, bundle_id = EXCLUDED.bundle_id, updated_at = EXCLUDED.updated_at",
    )
    .bind(id)
    .bind(&slug)
    .bind(author_id)
    .bind(title)
    .bind(summary)
    .bind(description)
    .bind(kind)
    .bind(category)
    .bind(tags)
    .bind(space_tags)
    .bind(cover_file)
    .bind(entry_file)
    .bind(size)
    .bind(status)
    .bind(bundle_id)
    .bind(windows_id)
    .bind(windows_entry)
    .bind(windows_size)
    .bind(sqlx::types::Json(&showcase))
    .bind(event_only)
    .bind(origin)
    .execute(&mut *tx)
    .await;

    let saved = match write {
        Ok(_) => {
            async {
                if let Some(event) = upload
                    && status == GameStatus::Published
                {
                    event.submit(&mut tx, author_id, id).await?;
                }
                fetch_game_detail(&mut tx, GameKey::Id(id), Some(author_id), GameAccess::Owner)
                    .await
            }
            .await
        }
        Err(err) => {
            if err.as_database_error().and_then(|err| err.constraint()) == Some("games_slug_key") {
                Err(AppError::conflict("这个作品 URL 已被使用"))
            } else {
                Err(err.into())
            }
        }
    };
    let saved = match saved {
        Ok(game) => game,
        Err(err) => {
            drop(tx);
            cleanup_game_files(state, new_bundle.map(|(id, _)| id), new_cover.as_deref()).await;
            cleanup_game_files(state, new_windows.map(|(id, _)| id), None).await;
            return Err(err);
        }
    };
    tx.commit().await?;

    state.github_games.wake();
    form.showcase.commit();
    if let Some(old) = &existing {
        old.showcase.retire(state, &showcase).await;
    }
    let retired_bundle = previous_bundle.filter(|id| !kept_previous && Some(*id) != bundle_id);
    let retired_cover = previous_cover.filter(|file| Some(*file) != cover_file);
    cleanup_game_files(state, retired_bundle, retired_cover).await;
    cleanup_game_files(
        state,
        previous_windows.filter(|id| Some(*id) != windows_id),
        None,
    )
    .await;
    tracing::info!(event = "game_saved", game_id = %id, ?status, bundle_replaced = new_bundle.is_some(), elapsed_ms = started.elapsed().as_millis());
    Ok(saved)
}

fn log_cleanup(result: io::Result<()>, asset: &str) {
    if let Err(err) = result
        && err.kind() != io::ErrorKind::NotFound
    {
        tracing::warn!(asset, error = %err, "could not remove retired game asset");
    }
}

async fn cleanup_game_files(state: &AppState, bundle: Option<Uuid>, cover: Option<&str>) {
    if let Some(id) = bundle {
        let name = id.to_string();
        log_cleanup(
            tokio::fs::remove_dir_all(state.games_dir().join(&name)).await,
            &name,
        );
    }
    if let Some(file) = cover {
        log_cleanup(
            tokio::fs::remove_file(state.covers_dir().join(file)).await,
            file,
        );
    }
}

#[handler]
pub async fn delete_game(
    Data(state): Data<&AppState>,
    asset_cache: Option<Data<&std::sync::Arc<crate::asset_cache::AssetCache>>>,
    jar: &CookieJar,
    PathParam(slug): PathParam<String>,
) -> AppResult<StatusCode> {
    let user = require_user(state, jar).await?;
    delete_owned_game(
        state,
        asset_cache.as_ref().map(|Data(ac)| ac.as_ref()),
        user.id,
        GameKey::Slug(&slug),
    )
    .await
}

#[handler]
pub async fn delete_my_game(
    Data(state): Data<&AppState>,
    asset_cache: Option<Data<&std::sync::Arc<crate::asset_cache::AssetCache>>>,
    jar: &CookieJar,
    PathParam(id): PathParam<Uuid>,
) -> AppResult<StatusCode> {
    let user = require_user(state, jar).await?;
    delete_owned_game(
        state,
        asset_cache.as_ref().map(|Data(ac)| ac.as_ref()),
        user.id,
        GameKey::Id(id),
    )
    .await
}

async fn delete_owned_game(
    state: &AppState,
    asset_cache: Option<&crate::asset_cache::AssetCache>,
    author_id: Uuid,
    key: GameKey<'_>,
) -> AppResult<StatusCode> {
    let mut tx = state.db.begin().await?;
    let game = fetch_game_detail(&mut tx, key, Some(author_id), GameAccess::Edit).await?;
    if game.item.author_id != author_id {
        return Err(AppError::forbidden("only the creator can delete this game"));
    }

    sqlx::query("DELETE FROM games WHERE id = $1")
        .bind(game.item.id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    if let Some(ac) = asset_cache {
        ac.invalidate_game(game.item.id);
        if let Some(cover) = game.item.cover_file.as_deref() {
            ac.invalidate_cover(cover);
        }
    }
    cleanup_game_files(state, game.item.bundle_id, game.item.cover_file.as_deref()).await;
    cleanup_game_files(state, game.item.windows_bundle_id, None).await;
    game.showcase.retire(state, &Default::default()).await;
    Ok(StatusCode::NO_CONTENT)
}

#[handler]
pub async fn record_play(
    Data(state): Data<&AppState>,
    Data(tickets): Data<&std::sync::Arc<crate::runtime::Tickets>>,
    PathParam(slug): PathParam<String>,
    jar: &CookieJar,
    req: &Request,
) -> AppResult<Json<PlayResp>> {
    let player = current_user_opt(state, jar).await?;
    let can_access_private_space = player.as_ref().is_some_and(|u| u.can_access_private_space);
    let mut tx = state.db.begin().await?;
    let (play_count, game_id, bundle): (i64, Uuid, Option<Uuid>) = sqlx::query_as(
        "UPDATE available_games SET play_count = play_count + 1
         WHERE slug = $1 AND status = 'published' AND kind <> 'windows_exe'
           AND ($2 OR 'normal' = ANY(space_tags))
         RETURNING play_count, id, bundle_id",
    )
    .bind(&slug)
    .bind(can_access_private_space)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::not_found("game not found"))?;
    // Only the play page supplies the runtime header. Ignore anonymous visits
    // and simple POSTs from forms inside untrusted game frames.
    if let Some(player) = player
        && req.header("x-games-hub-runtime").is_some()
    {
        sqlx::query(
            "INSERT INTO play_history (user_id,game_id) VALUES ($1,$2)
             ON CONFLICT (user_id,game_id) DO UPDATE
             SET plays=play_history.plays+1, last_played_at=clock_timestamp()",
        )
        .bind(player.id)
        .bind(game_id)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    let runtime_ticket = match bundle {
        Some(id) if req.header("x-games-hub-runtime") == Some(&format!("{RUNTIME_PREFIX}{id}")) => {
            tickets.issue(game_id, id).await
        }
        _ => None,
    };
    Ok(Json(PlayResp {
        play_count,
        runtime_ticket,
    }))
}

#[handler]
pub async fn serve_play_file(
    Data(state): Data<&AppState>,
    asset_cache: Option<Data<&std::sync::Arc<crate::asset_cache::AssetCache>>>,
    PathParam((key, rel_path)): PathParam<(String, String)>,
    req: &Request,
) -> AppResult<Response> {
    let (version, runtime, variant_tag) = if let Some(id) = key.strip_prefix(RUNTIME_PREFIX) {
        (Some(id), Some(RUNTIME), "r5")
    } else if let Some(id) = key.strip_prefix("r4-") {
        (Some(id), Some(RUNTIME_V4), "r4")
    } else if let Some(id) = key.strip_prefix("r3-") {
        (Some(id), Some(RUNTIME_V3), "r3")
    } else if let Some(id) = key.strip_prefix("r2-") {
        (Some(id), Some(RUNTIME_V2), "r2")
    } else if let Some(id) = key.strip_prefix("r1-") {
        (Some(id), Some(RUNTIME_V1), "r1")
    } else {
        (key.strip_prefix("v-"), None, "raw")
    };
    let id = Uuid::parse_str(version.unwrap_or(&key))
        .map_err(|_| AppError::bad_request("invalid game file id"))?;
    let safe_rel =
        sanitize_rel_path(&rel_path).ok_or_else(|| AppError::bad_request("invalid asset path"))?;
    if safe_rel
        .file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|n| n.ends_with(".ghub.gz"))
    {
        return Err(AppError::not_found("asset not found"));
    }
    let allow_legacy = version.is_none();
    let cache_ref = asset_cache.as_ref().map(|Data(ac)| ac.as_ref());
    let (game_id, bundle_id, event_only) = match cache_ref
        .and_then(|ac| ac.get_bundle(id, allow_legacy))
    {
        Some((game, bundle)) => (game, bundle, false),
        None => {
            let resolved: (Uuid, Uuid, bool) = sqlx::query_as(
                "SELECT id, bundle_id, event_only FROM available_games
                 WHERE (bundle_id = $1 OR (id = $1 AND $2)) AND status = 'published' AND kind <> 'windows_exe'",
            )
            .bind(id)
            .bind(allow_legacy)
            .fetch_optional(&state.db)
            .await?
            .ok_or_else(|| AppError::not_found("game file not found"))?;
            // An activity can disappear independently of a game's version.
            if !resolved.2
                && let Some(ac) = cache_ref
            {
                ac.put_bundle(id, allow_legacy, resolved.0, resolved.1);
            }
            resolved
        }
    };
    let full = state
        .games_dir()
        .join(bundle_id.to_string())
        .join(&safe_rel);

    // Legacy game IDs can resolve to a different bundle after an update.
    let cache = if !event_only && (version.is_some() || id != game_id) {
        IMMUTABLE_ASSET
    } else {
        "no-store"
    };
    play_response_cached(&full, cache, req, runtime, variant_tag, cache_ref).await
}

pub(crate) fn accepts_gzip(req: &Request) -> bool {
    req.headers()
        .get_all(header::ACCEPT_ENCODING)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .any(|item| {
            let (coding, weight) = item.split_once(';').unwrap_or((item, "q=1"));
            coding.trim().eq_ignore_ascii_case("gzip")
                && weight.trim().split_once('=').is_some_and(|(key, value)| {
                    key.trim().eq_ignore_ascii_case("q")
                        && value
                            .trim()
                            .parse::<f32>()
                            .is_ok_and(|q| q > 0.0 && q <= 1.0)
                })
        })
}

// Insert the bridge before game scripts without forcing standards-mode games into quirks mode.
fn runtime_offset(prefix: &[u8]) -> usize {
    let mut rest = prefix
        .strip_prefix(b"\xef\xbb\xbf")
        .unwrap_or(prefix)
        .trim_ascii_start();
    while let Some(comment) = rest.strip_prefix(b"<!--") {
        let Some(end) = comment.windows(3).position(|s| s == b"-->") else {
            break;
        };
        rest = comment[end + 3..].trim_ascii_start();
    }
    if rest
        .get(..9)
        .is_some_and(|s| s.eq_ignore_ascii_case(b"<!doctype"))
        && let Some(end) = rest.iter().position(|&b| b == b'>')
    {
        rest = &rest[end + 1..];
    }
    prefix.len() - rest.len()
}

#[cfg(test)]
async fn play_response(
    path: &Path,
    cache: &'static str,
    req: &Request,
    runtime: Option<&'static str>,
) -> AppResult<Response> {
    play_response_cached(path, cache, req, runtime, "raw", None).await
}

async fn play_response_cached(
    path: &Path,
    cache: &'static str,
    req: &Request,
    runtime: Option<&'static str>,
    variant_tag: &str,
    asset_cache: Option<&crate::asset_cache::AssetCache>,
) -> AppResult<Response> {
    let (mut file, mut len) = open_asset(path).await?;
    let content_type = crate::content_type_for_static(path);
    let mut prefix = Vec::new();
    let mut skip_source_bytes = 0u64;
    let is_html_with_runtime = runtime.is_some() && content_type.starts_with("text/html");
    if let Some(script) = runtime.filter(|_| is_html_with_runtime) {
        let read_n = (&mut file).take(8192).read_to_end(&mut prefix).await?;
        skip_source_bytes = read_n as u64;
        let offset = runtime_offset(&prefix);
        prefix.splice(offset..offset, script.bytes());
        len += script.len() as u64;
    }
    let compressible = len >= 1024
        && (content_type.starts_with("text/")
            || matches!(
                content_type.as_str(),
                "application/json" | "application/wasm" | "image/svg+xml" | "application/xml"
            ));
    let mut response = Response::builder()
        .header(header::CONTENT_TYPE, content_type)
        .header(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static(
                "sandbox allow-scripts allow-pointer-lock allow-forms allow-downloads",
            ),
        )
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
        .header(header::CACHE_CONTROL, cache);

    if compressible {
        response = response.header(header::VARY, "Accept-Encoding");
        if accepts_gzip(req) {
            if cache == IMMUTABLE_ASSET
                && let Some(ac) = asset_cache
            {
                let effective_tag = if is_html_with_runtime {
                    variant_tag
                } else {
                    "raw"
                };
                if let Ok(gz_path) = ac
                    .ensure_precompressed_gzip(
                        path,
                        effective_tag,
                        prefix.clone(),
                        skip_source_bytes,
                    )
                    .await
                    && let Ok((gz_file, gz_len)) = open_asset(&gz_path).await
                {
                    return Ok(response
                        .header(header::CONTENT_ENCODING, "gzip")
                        .header(header::CONTENT_LENGTH, gz_len)
                        .body(Body::from_async_read(tokio::io::BufReader::with_capacity(
                            COPY_BUFFER_BYTES,
                            gz_file,
                        ))));
                }
            }
            let reader = AsyncReadExt::chain(
                std::io::Cursor::new(prefix),
                tokio::io::BufReader::with_capacity(COPY_BUFFER_BYTES, file),
            );
            let gzip = GzipEncoder::with_quality(reader, Level::Precise(4));
            return Ok(response
                .header(header::CONTENT_ENCODING, "gzip")
                .body(Body::from_async_read(gzip)));
        }
    }
    let reader = AsyncReadExt::chain(
        std::io::Cursor::new(prefix),
        tokio::io::BufReader::with_capacity(COPY_BUFFER_BYTES, file),
    );
    Ok(response
        .header(header::CONTENT_LENGTH, len)
        .body(Body::from_async_read(reader)))
}

#[handler]
pub async fn serve_cover(
    Data(state): Data<&AppState>,
    asset_cache: Option<Data<&std::sync::Arc<crate::asset_cache::AssetCache>>>,
    PathParam(file): PathParam<String>,
) -> AppResult<Response> {
    if file.contains('/') || file.contains('\\') || file.contains("..") || file.is_empty() {
        return Err(AppError::bad_request("invalid cover path"));
    }
    let cache_ref = asset_cache.as_ref().map(|Data(ac)| ac.as_ref());
    // Only permanent catalogue entries can use the immutable cover cache.
    let cache = if cache_ref.is_some_and(|ac| ac.get_cover(&file) == Some(true)) {
        IMMUTABLE_ASSET
    } else {
        let event_only: bool = sqlx::query_scalar(
            "SELECT event_only FROM available_games WHERE cover_file=$1 AND status='published' LIMIT 1",
        )
        .bind(&file)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| AppError::not_found("cover not found"))?;
        if event_only {
            "private, no-store"
        } else {
            if let Some(ac) = cache_ref {
                ac.put_cover(file.clone(), true);
            }
            IMMUTABLE_ASSET
        }
    };
    cover_response(state, &file, cache).await
}

#[handler]
pub async fn serve_my_cover(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    PathParam((id, file)): PathParam<(Uuid, String)>,
) -> AppResult<Response> {
    let user = require_user(state, jar).await?;
    let cover: String = sqlx::query_scalar(
        "SELECT cover_file FROM games WHERE id = $1 AND author_id = $2 AND cover_file = $3",
    )
    .bind(id)
    .bind(user.id)
    .bind(&file)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::not_found("cover not found"))?;
    cover_response(state, &cover, "no-store").await
}

pub(crate) async fn open_asset(path: &Path) -> AppResult<(tokio::fs::File, u64)> {
    let file = tokio::fs::File::open(path)
        .await
        .map_err(|err| match err.kind() {
            io::ErrorKind::NotFound | io::ErrorKind::IsADirectory => {
                AppError::not_found("asset not found")
            }
            _ => err.into(),
        })?;
    let metadata = file.metadata().await?;
    if !metadata.is_file() {
        return Err(AppError::not_found("asset not found"));
    }
    Ok((file, metadata.len()))
}

async fn cover_response(state: &AppState, file: &str, cache: &'static str) -> AppResult<Response> {
    let full = state.covers_dir().join(file);
    let (file, len) = open_asset(&full).await?;
    let mime = mime_guess::from_path(&full)
        .first_or_octet_stream()
        .essence_str()
        .to_owned();
    Ok(Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::CACHE_CONTROL, cache)
        .header(header::CONTENT_LENGTH, len)
        .body(Body::from_async_read(tokio::io::BufReader::with_capacity(
            COPY_BUFFER_BYTES,
            file,
        ))))
}

#[cfg(test)]
mod tests {
    use std::io::Cursor;

    use flate2::{Compression, write::GzEncoder};
    use tempfile::tempdir;
    use zip::{ZipWriter, write::SimpleFileOptions};

    use super::*;

    fn staged(dir: &Path, data: &[u8]) -> UploadFile {
        UploadFile::from_bytes(dir, data).unwrap()
    }

    fn exe_sample() -> Vec<u8> {
        let mut data = vec![0; 512];
        data[..2].copy_from_slice(b"MZ");
        data[60] = 64;
        data[64..68].copy_from_slice(b"PE\0\0");
        data[68..70].copy_from_slice(&0x8664u16.to_le_bytes());
        data[70] = 1;
        data[84] = 240;
        data[86] = 2;
        data[88..90].copy_from_slice(&0x20bu16.to_le_bytes());
        data[156] = 3;
        data
    }

    #[test]
    fn invalid_native_files_never_become_bundles() {
        let tmp = tempdir().unwrap();
        for bad in [0, 60, 64, 70, 86, 88, 156] {
            let mut data = exe_sample();
            data[bad] = 0;
            let dest = tmp.path().join("invalid");
            assert!(store_game_bundle(GameUpload::Exe(staged(tmp.path(), &data)), &dest).is_err());
            assert!(!dest.exists());
        }
    }

    async fn upload_app(db: &PgPool, dir: &Path) -> (impl poem::Endpoint, String) {
        use poem::{EndpointExt, Route, get, middleware::CookieJarManager, post};
        use std::sync::Arc;
        let state = AppState {
            db: db.clone(),
            http: reqwest::Client::new(),
            github_games: Arc::new(crate::github_games::GithubGames::default()),
            cfg: Arc::new(crate::state::AppConfig {
                data_dir: dir.to_owned(),
                frontend_dir: Default::default(),
                docs_dir: Default::default(),
                cookie_secure: false,
            }),
        };
        fs::create_dir_all(state.games_dir()).unwrap();
        fs::create_dir_all(state.covers_dir()).unwrap();
        let author = Uuid::new_v4();
        sqlx::query("INSERT INTO users (id,username,display_name,password_hash) VALUES ($1,'creator','creator','')").bind(author).execute(db).await.unwrap();
        let session = crate::auth::new_session(&state, db, author).await.unwrap();
        let cookie = format!("{}={}", session.name(), session.value_str());
        let app = Route::new()
            .at("/upload", post(upload_game))
            .at("/native/:id/:sha", get(download_exe))
            .at("/play-files/:id/*path", get(serve_play_file))
            .with(CookieJarManager::new())
            .data(state);
        (app, cookie)
    }

    #[sqlx::test(migrations = "./migrations")]
    #[ignore = "requires a local PostgreSQL DATABASE_URL"]
    async fn streams_large_html_cover_and_windows_attachment(db: PgPool) {
        use poem::{Endpoint, http::Method};
        let tmp = tempdir().unwrap();
        let (app, cookie) = upload_app(&db, tmp.path()).await;
        let html_size = MAX_UNCOMPRESSED_BYTES + 1;
        let exe_size = 80 * 1024 * 1024 + 1;
        let cover_size = 5 * 1024 * 1024 + 1;
        let exe = exe_sample();
        let padding = exe_size - exe.len() as u64;
        let body = tokio::io::empty()
            .chain(&b"--gh\r\nContent-Disposition: form-data; name=\"title\"\r\n\r\nExample\r\n--gh\r\nContent-Disposition: form-data; name=\"game_file\"; filename=\"index.html\"\r\n\r\n"[..])
            .chain(tokio::io::repeat(b'x').take(html_size))
            .chain(&b"\r\n--gh\r\nContent-Disposition: form-data; name=\"windows_file\"; filename=\"game.exe\"\r\n\r\n"[..])
            .chain(Cursor::new(exe))
            .chain(tokio::io::repeat(0).take(padding))
            .chain(&b"\r\n--gh\r\nContent-Disposition: form-data; name=\"cover_file\"; filename=\"cover.png\"\r\n\r\n"[..])
            .chain(tokio::io::repeat(1).take(cover_size))
            .chain(&b"\r\n--gh--\r\n"[..]);
        let response = app
            .get_response(
                Request::builder()
                    .method(Method::POST)
                    .uri("/upload".parse().unwrap())
                    .header("cookie", cookie)
                    .header("content-type", "multipart/form-data; boundary=gh")
                    .body(Body::from_async_read(body)),
            )
            .await;
        assert_eq!(response.status(), StatusCode::OK);
        let game = response
            .into_body()
            .into_json::<serde_json::Value>()
            .await
            .unwrap();
        assert_eq!(game["file_size_bytes"], html_size);
        assert_eq!(game["windows_size_bytes"], exe_size);
        let cover = tmp
            .path()
            .join("covers")
            .join(game["cover_file"].as_str().unwrap());
        assert_eq!(fs::metadata(cover).unwrap().len(), cover_size);
    }

    #[sqlx::test(migrations = "./migrations")]
    #[ignore = "requires a local PostgreSQL DATABASE_URL"]
    async fn native_games_require_login_are_pinned_and_never_play_inline(db: PgPool) {
        use poem::{Endpoint, http::Method};
        use sha2::{Digest, Sha256};
        let tmp = tempdir().unwrap();
        let (app, cookie) = upload_app(&db, tmp.path()).await;
        let data = exe_sample();
        let hash = hex::encode(Sha256::digest(&data));
        let mut body=b"--gh\r\nContent-Disposition: form-data; name=\"title\"\r\n\r\nEcho\r\n--gh\r\nContent-Disposition: form-data; name=\"game_file\"; filename=\"echo.EXE\"\r\nContent-Type: application/octet-stream\r\n\r\n".to_vec();
        body.extend_from_slice(&data);
        body.extend_from_slice(b"\r\n--gh--\r\n");
        let upload = app
            .get_response(
                Request::builder()
                    .method(Method::POST)
                    .uri("/upload".parse().unwrap())
                    .header("cookie", &cookie)
                    .header("content-type", "multipart/form-data; boundary=gh")
                    .body(body),
            )
            .await;
        assert_eq!(upload.status(), StatusCode::OK);
        let game = upload
            .into_body()
            .into_json::<serde_json::Value>()
            .await
            .unwrap();
        assert_eq!(game["kind"], "windows_exe");
        assert_eq!(game["entry_file"], format!("{hash}.exe"));
        assert!(game["play_url"].is_null());
        let id = game["id"].as_str().unwrap();
        let path = format!("/native/{id}/{hash}");
        let get = |url: &str, auth: bool| {
            let mut req = Request::builder().uri(url.parse().unwrap());
            if auth {
                req = req.header("cookie", &cookie);
            }
            app.get_response(req.finish())
        };
        assert_eq!(get(&path, false).await.status(), StatusCode::UNAUTHORIZED);
        let res = get(&path, true).await;
        assert_eq!(res.status(), StatusCode::OK);
        assert_eq!(
            res.headers()[header::CONTENT_TYPE],
            "application/octet-stream"
        );
        assert!(
            res.headers()[header::CONTENT_DISPOSITION]
                .to_str()
                .unwrap()
                .starts_with("attachment;")
        );
        assert_eq!(res.into_body().into_vec().await.unwrap(), data);
        assert_eq!(
            get(&format!("/play-files/{id}/{hash}.exe"), true)
                .await
                .status(),
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            get(&format!("/native/{id}/{}", "0".repeat(64)), true)
                .await
                .status(),
            StatusCode::NOT_FOUND
        );
        sqlx::query("UPDATE games SET status='draft' WHERE id=$1")
            .bind(Uuid::parse_str(id).unwrap())
            .execute(&db)
            .await
            .unwrap();
        assert_eq!(get(&path, true).await.status(), StatusCode::NOT_FOUND);
    }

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

    #[tokio::test]
    async fn runtime_preserves_doctype_and_keeps_original_bytes_available() {
        let tmp = tempdir().unwrap();
        let path = tmp.path().join("index.html");
        let start = "\u{feff} \n<!-- build -->\n<!DoCtYpE html>";
        let body = format!("<html><script>game()</script>{}</html>", "a".repeat(12000));
        let source = format!("{start}{body}");
        fs::write(&path, &source).unwrap();
        let request = Request::default();
        let res = play_response(&path, IMMUTABLE_ASSET, &request, Some(RUNTIME))
            .await
            .unwrap();
        let length: usize = res.header(header::CONTENT_LENGTH).unwrap().parse().unwrap();
        let html = res.into_body().into_string().await.unwrap();
        assert_eq!(html.len(), length);
        assert!(html.starts_with(&format!("{start}<script>")));
        assert!(html.contains("games-hub:console"));
        assert!(html.contains("games-hub:runtime"));
        assert!(html.contains("games-hub:asset"));
        assert!(!RUNTIME_V4.contains("games-hub:asset"));
        assert!(html.ends_with(&body));

        let raw = play_response(&path, IMMUTABLE_ASSET, &request, None)
            .await
            .unwrap();
        assert_eq!(raw.into_body().into_string().await.unwrap(), source);
    }

    #[tokio::test]
    async fn play_stream_negotiates_gzip_and_preserves_sandbox_headers() {
        let tmp = tempdir().unwrap();
        let path = tmp.path().join("game.js");
        let source = "console.log('fixture');\n".repeat(12_000);
        fs::write(&path, &source).unwrap();
        let request = |encoding: &'static str| {
            Request::builder()
                .header(header::ACCEPT_ENCODING, encoding)
                .finish()
        };
        let res = play_response(
            &path,
            IMMUTABLE_ASSET,
            &request("br, GZip; q=0.8"),
            Some(RUNTIME),
        )
        .await
        .unwrap();
        assert_eq!(res.header(header::CONTENT_ENCODING), Some("gzip"));
        assert_eq!(res.header(header::CONTENT_LENGTH), None);
        assert_eq!(res.header(header::VARY), Some("Accept-Encoding"));
        assert_eq!(
            res.header(header::CONTENT_TYPE),
            Some("text/javascript; charset=utf-8")
        );
        assert_eq!(res.header(header::CACHE_CONTROL), Some(IMMUTABLE_ASSET));
        assert_eq!(res.header(header::ACCESS_CONTROL_ALLOW_ORIGIN), Some("*"));
        assert_eq!(
            res.header("Cross-Origin-Resource-Policy"),
            Some("cross-origin")
        );
        assert_eq!(res.header(header::X_CONTENT_TYPE_OPTIONS), Some("nosniff"));
        assert_eq!(
            res.header(header::CONTENT_SECURITY_POLICY),
            Some("sandbox allow-scripts allow-pointer-lock allow-forms allow-downloads")
        );
        let compressed = res.into_body().into_vec().await.unwrap();
        let mut decoded = String::new();
        MultiGzDecoder::new(&compressed[..])
            .read_to_string(&mut decoded)
            .unwrap();
        assert_eq!(decoded, source);

        let res = play_response(&path, "no-store", &request("gzip;q=0, *"), None)
            .await
            .unwrap();
        assert_eq!(res.header(header::VARY), Some("Accept-Encoding"));
        assert_eq!(res.header(header::CONTENT_ENCODING), None);
        assert_eq!(res.header(header::CACHE_CONTROL), Some("no-store"));
        assert_eq!(
            res.headers()[header::CONTENT_LENGTH],
            source.len().to_string()
        );
        assert_eq!(res.into_body().into_string().await.unwrap(), source);
    }

    #[tokio::test]
    async fn small_and_binary_assets_stream_unchanged() {
        let tmp = tempdir().unwrap();
        let req = Request::builder()
            .header(header::ACCEPT_ENCODING, "gzip")
            .finish();
        for (name, size) in [("index.html", 512), ("image.png", COPY_BUFFER_BYTES + 1)] {
            let path = tmp.path().join(name);
            let bytes = vec![42; size];
            fs::write(&path, &bytes).unwrap();
            let res = play_response(&path, IMMUTABLE_ASSET, &req, None)
                .await
                .unwrap();
            assert_eq!(res.header(header::CONTENT_ENCODING), None);
            assert_eq!(res.headers()[header::CONTENT_LENGTH], size.to_string());
            assert_eq!(res.into_body().into_vec().await.unwrap(), bytes);
        }
    }

    #[sqlx::test(migrations = "./migrations")]
    #[ignore = "requires a local PostgreSQL DATABASE_URL"]
    async fn game_alias_tracks_replacements_but_version_urls_never_switch_files(db: PgPool) {
        use poem::{Endpoint, EndpointExt, Route, get};
        use std::sync::Arc;

        let tmp = tempdir().unwrap();
        let state = AppState {
            db: db.clone(),
            http: reqwest::Client::new(),
            github_games: Arc::new(crate::github_games::GithubGames::default()),
            cfg: Arc::new(crate::state::AppConfig {
                data_dir: tmp.path().to_owned(),
                frontend_dir: tmp.path().join("frontend"),
                docs_dir: tmp.path().join("docs"),
                cookie_secure: false,
            }),
        };
        crate::seed::seed_if_empty(&state).await.unwrap();
        let original = fetch_public_game(&db, "neon-drift", None, false)
            .await
            .unwrap();
        let id = original.item.id;
        let old_url = original.play_url.unwrap();
        assert!(old_url.starts_with("/play-files/r5-"));
        let alias = format!("/play-files/{id}/index.html");
        let previous_version = format!("/play-files/v-{id}/index.html");
        let replacement = Uuid::new_v4();
        store_game_bundle(
            GameUpload::Html(staged(&state.games_dir(), b"new")),
            &state.games_dir().join(replacement.to_string()),
        )
        .unwrap();
        let app = Route::new()
            .at("/play-files/:id/*path", get(serve_play_file))
            .data(state);
        let load =
            |path: &str| app.get_response(Request::builder().uri(path.parse().unwrap()).finish());
        let v4 = load(&old_url.replace("/r5-", "/r4-"))
            .await
            .into_body()
            .into_string()
            .await
            .unwrap();
        assert!(v4.contains("games-hub:focus"));
        assert!(!v4.contains("games-hub:asset"));
        let v3 = load(&old_url.replace("/r5-", "/r3-"))
            .await
            .into_body()
            .into_string()
            .await
            .unwrap();
        assert!(v3.contains("foreignObject"));
        assert!(!v3.contains("games-hub:focus"));
        let v2 = load(&old_url.replace("/r5-", "/r2-"))
            .await
            .into_body()
            .into_string()
            .await
            .unwrap();
        assert!(v2.contains("games-hub:runtime"));
        assert!(!v2.contains("foreignObject"));
        let v1 = load(&old_url.replace("/r5-", "/r1-"))
            .await
            .into_body()
            .into_string()
            .await
            .unwrap();
        assert!(v1.contains("games-hub:console"));
        assert!(!v1.contains("games-hub:runtime"));
        assert_eq!(
            load(&old_url).await.header(header::CACHE_CONTROL),
            Some(IMMUTABLE_ASSET)
        );
        assert_eq!(
            load(&alias).await.header(header::CACHE_CONTROL),
            Some("no-store")
        );
        assert_eq!(
            load(&previous_version).await.header(header::CACHE_CONTROL),
            Some(IMMUTABLE_ASSET)
        );

        sqlx::query("UPDATE games SET bundle_id = $1 WHERE id = $2")
            .bind(replacement)
            .bind(id)
            .execute(&db)
            .await
            .unwrap();
        let new_url = fetch_public_game(&db, "neon-drift", None, false)
            .await
            .unwrap()
            .play_url
            .unwrap();
        assert_ne!(old_url, new_url);
        assert_eq!(load(&old_url).await.status(), StatusCode::NOT_FOUND);
        assert_eq!(
            load(&previous_version).await.status(),
            StatusCode::NOT_FOUND
        );
        let current = load(&new_url).await;
        assert_eq!(current.header(header::CACHE_CONTROL), Some(IMMUTABLE_ASSET));
        let html = current.into_body().into_string().await.unwrap();
        assert!(html.contains("games-hub:console"));
        assert!(html.contains("games-hub:focus"));
        assert!(html.ends_with("</script>new"));
        let legacy = load(&alias).await;
        assert_eq!(legacy.header(header::CACHE_CONTROL), Some("no-store"));
        assert_eq!(legacy.into_body().into_string().await.unwrap(), "new");

        sqlx::query("UPDATE games SET status = 'draft' WHERE id = $1")
            .bind(id)
            .execute(&db)
            .await
            .unwrap();
        assert_eq!(load(&new_url).await.status(), StatusCode::NOT_FOUND);
        assert_eq!(load(&alias).await.status(), StatusCode::NOT_FOUND);
    }

    #[test]
    fn limits_new_tags_to_three_distinct_values() {
        assert_eq!(
            parse_tags("合作，探索, #剧情, 合作", &[]).unwrap(),
            ["合作", "探索", "剧情"]
        );
        assert!(parse_tags("合作，探索, 剧情, 解谜", &[]).is_err());
    }

    #[test]
    fn allows_resubmitting_existing_tags_over_the_limit() {
        let previous = ["合作", "探索", "剧情", "解谜"].map(str::to_owned);
        assert_eq!(
            parse_tags("合作, 探索, 剧情, 解谜", &previous).unwrap(),
            previous
        );
        assert!(parse_tags("合作, 探索, 剧情, 解谜, 动作", &previous).is_err());
        assert!(parse_tags("合作, 探索, 剧情, 动作", &previous).is_err());
        assert_eq!(
            parse_tags("合作, 探索", &previous).unwrap(),
            ["合作", "探索"]
        );
    }

    #[test]
    fn stores_single_html_game() {
        let dir = tempdir().unwrap();
        let dest = dir.path().join("g1");
        let bundle = store_game_bundle(
            GameUpload::Html(staged(dir.path(), b"<h1>Pong</h1>")),
            &dest,
        )
        .unwrap();
        assert_eq!(bundle.kind, "single_html");
        assert_eq!(bundle.entry_file, "index.html");
        assert_eq!(
            fs::read_to_string(dest.join("index.html")).unwrap(),
            "<h1>Pong</h1>"
        );
    }

    #[test]
    fn stores_and_bounds_gzip_html() {
        let dir = tempdir().unwrap();
        let dest = dir.path().join("html");
        let html = b"<!DOCTYPE html><h1>Example</h1>";
        let mut gzip = GzEncoder::new(Vec::new(), Compression::fast());
        gzip.write_all(html).unwrap();
        let data = gzip.finish().unwrap();
        let upload = |bytes: &[u8]| GameUpload::GzipHtml(staged(dir.path(), bytes));
        let bundle = store_game_bundle(upload(&data), &dest).unwrap();
        assert_eq!(bundle.file_size_bytes, html.len() as i64);
        assert_eq!(fs::read(dest.join("index.html")).unwrap(), html);

        let mut gzip = GzEncoder::new(Vec::new(), Compression::fast());
        let size = 40 * 1024 * 1024 + 1;
        io::copy(&mut io::repeat(b'a').take(size), &mut gzip).unwrap();
        let large = gzip.finish().unwrap();
        let stored = store_game_bundle(upload(&large), &dir.path().join("large")).unwrap();
        assert_eq!(stored.file_size_bytes, size as i64);
        let oversized = dir.path().join("oversized");
        assert!(store_game_bundle(upload(&large.repeat(3)), &oversized).is_err());
        let truncated = dir.path().join("truncated");
        assert!(store_game_bundle(upload(&data[..data.len() - 3]), &truncated).is_err());
        assert!(!oversized.exists());
        assert!(!truncated.exists());
    }

    #[test]
    fn empty_or_invalid_uploads_leave_no_files() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        for kind in [
            GameUpload::Html,
            GameUpload::Zip,
            GameUpload::Exe,
            GameUpload::GzipHtml,
        ] {
            assert!(store_game_bundle(kind(staged(root, b"")), &root.join("empty")).is_err());
        }
        for (name, data) in [("cover.png", &b""[..]), ("cover.html", &b"x"[..])] {
            assert!(store_cover_image(name, staged(root, data), root, Uuid::new_v4()).is_err());
        }
        assert_eq!(root.read_dir().unwrap().count(), 0);
    }

    #[tokio::test]
    async fn cleanup_only_removes_stale_partial_uploads() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        let active = staged(root, b"active");
        let (file, stale) = UploadFile::create(root).unwrap().keep().unwrap();
        file.set_modified(std::time::SystemTime::UNIX_EPOCH)
            .unwrap();
        drop(file);
        let other = root.join("cover.png");
        let file = fs::File::create(&other).unwrap();
        file.set_modified(std::time::SystemTime::UNIX_EPOCH)
            .unwrap();
        drop(file);
        clean_partial_uploads(root, std::time::Duration::from_secs(86400))
            .await
            .unwrap();
        assert!(!stale.exists());
        assert!(active.file.path().exists());
        assert!(other.exists());
    }

    #[test]
    fn zip_is_limited_by_extracted_size_only() {
        let dir = tempdir().unwrap();
        let store = |size, name: &str| {
            let mut zip = ZipWriter::new(NamedTempFile::new_in(dir.path()).unwrap());
            let options =
                SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
            zip.start_file("index.html", options).unwrap();
            io::copy(&mut io::repeat(b'x').take(size), &mut zip).unwrap();
            let file = zip.finish().unwrap();
            let bytes = file.as_file().metadata().unwrap().len();
            store_game_bundle(
                GameUpload::Zip(UploadFile { file, bytes }),
                &dir.path().join(name),
            )
        };
        let size = 80 * 1024 * 1024 + 1;
        assert_eq!(store(size, "large").unwrap().file_size_bytes, size as i64);
        let err = store(MAX_UNCOMPRESSED_BYTES + 1, "rejected").unwrap_err();
        assert!(err.to_string().contains("ZIP uncompressed size"));
        assert!(!dir.path().join("rejected").exists());
    }

    #[test]
    fn unwraps_single_root_folder_in_zip() {
        let dir = tempdir().unwrap();
        let dest = dir.path().join("g2");
        let z = build_zip(&[
            ("my-game/index.html", b"<html>ok</html>"),
            ("my-game/js/app.js", b"console.log(1)"),
        ]);
        let bundle = store_game_bundle(GameUpload::Zip(staged(dir.path(), &z)), &dest).unwrap();
        assert_eq!(bundle.kind, "zip_bundle");
        assert_eq!(bundle.entry_file, "index.html");
        assert!(dest.join("index.html").is_file());
        assert!(dest.join("js/app.js").is_file());
    }

    #[test]
    fn rejects_zip_slip_and_missing_html() {
        let dir = tempdir().unwrap();
        let evil = build_zip(&[("../escape.txt", b"nope"), ("index.html", b"hi")]);
        assert!(
            store_game_bundle(
                GameUpload::Zip(staged(dir.path(), &evil)),
                &dir.path().join("g3")
            )
            .is_err()
        );

        let no_html = build_zip(&[("readme.txt", b"hello")]);
        assert!(
            store_game_bundle(
                GameUpload::Zip(staged(dir.path(), &no_html)),
                &dir.path().join("g4")
            )
            .is_err()
        );
    }

    #[test]
    fn slug_handles_unicode_titles() {
        let s = make_slug("霓虹漂移 Neon Drift!");
        assert!(s.starts_with("neon-drift-"));
        let zh = make_slug("纯中文小游戏");
        assert!(zh.starts_with("game-"));
    }

    #[test]
    fn custom_slug_is_a_single_readable_url_segment() {
        assert_eq!(validate_slug(" lantern-2 ").unwrap(), "lantern-2");
        for invalid in [
            "",
            "Game",
            "game--two",
            "-game",
            "game-",
            "game/two",
            "game?two",
        ] {
            assert!(validate_slug(invalid).is_err(), "accepted {invalid:?}");
        }
        assert!(validate_slug(&"a".repeat(MAX_SLUG_LEN + 1)).is_err());
    }

    #[test]
    fn category_names_keep_existing_genres_and_normalize_ai_slop() {
        assert_eq!(canonical_category("  ai-sLOP "), Some("AI-Slop"));
        assert_eq!(canonical_category("Puzzle"), Some("puzzle"));
        assert_eq!(canonical_category("unknown"), None);
    }

    #[sqlx::test(migrations = "./migrations")]
    #[ignore = "requires a local PostgreSQL DATABASE_URL"]
    async fn ai_slop_is_opt_in_and_respects_catalogue_visibility(db: PgPool) {
        let owner = Uuid::new_v4();
        sqlx::query("INSERT INTO users (id,username,display_name,password_hash) VALUES ($1,'player','Player','')")
            .bind(owner)
            .execute(&db)
            .await
            .unwrap();
        for (slug, category, status, space) in [
            ("game", "puzzle", "published", "normal"),
            ("prototype", "AI-Slop", "published", "normal"),
            ("hidden", "AI-Slop", "published", "restricted"),
            ("draft", "AI-Slop", "draft", "normal"),
        ] {
            sqlx::query(
                "INSERT INTO games (id,bundle_id,slug,title,author_id,kind,category,status,space_tags)
                 VALUES ($1,$1,$2,$2,$3,'single_html',$4,$5,ARRAY[$6])",
            )
            .bind(Uuid::new_v4())
            .bind(slug)
            .bind(owner)
            .bind(category)
            .bind(status)
            .bind(space)
            .execute(&db)
            .await
            .unwrap();
        }
        for (category, slug) in [
            (None, "game"),
            (Some("all"), "game"),
            (Some("Puzzle"), "game"),
            (Some("ai-slop"), "prototype"),
        ] {
            let query = ListGamesQuery {
                category: category.map(str::to_owned),
                space: Some("all".into()),
                ..Default::default()
            };
            let result = query_games(&db, query, None, false).await.unwrap();
            assert_eq!(result.total, 1);
            assert_eq!(result.items.len(), 1);
            assert_eq!(result.items[0].item.slug, slug);
        }
        let owned = fetch_my_games(&db, owner).await.unwrap();
        assert_eq!(
            owned
                .iter()
                .filter(|item| item.game.category == "AI-Slop")
                .count(),
            3
        );
    }

    #[test]
    fn parses_space_tags_and_enforces_rules() {
        assert_eq!(parse_space_tags("").unwrap(), vec!["normal"]);
        assert_eq!(parse_space_tags("normal").unwrap(), vec!["normal"]);
        assert_eq!(parse_space_tags("restricted").unwrap(), vec!["restricted"]);
        assert_eq!(parse_space_tags("R18").unwrap(), vec!["nsfw"]);
        assert_eq!(
            parse_space_tags("nsfw, restricted, r18").unwrap(),
            vec!["restricted", "nsfw"]
        );
        assert!(parse_space_tags("normal, restricted").is_err());
        assert!(parse_space_tags("normal, nsfw").is_err());
        assert!(parse_space_tags("unknown_tag").is_err());
    }
}
