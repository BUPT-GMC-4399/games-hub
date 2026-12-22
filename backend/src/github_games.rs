use std::{
    path::PathBuf,
    time::{Duration, Instant},
};

use chrono::{DateTime, Utc};
use poem::{
    handler,
    http::StatusCode,
    web::{Data, Json, Path, Query, cookie::CookieJar},
};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use sha2::{Digest, Sha256};
use sqlx::{FromRow, PgConnection};
use tokio::{
    io::{AsyncWriteExt, BufWriter},
    sync::Semaphore,
};
use url::Url;
use uuid::Uuid;

use crate::{
    auth::require_user,
    error::{AppError, AppResult},
    games::{GameUpload, store_game_bundle},
    state::AppState,
};

const GITHUB_API: &str = "https://api.github.com/";
const MAX_RELEASE_ZIP_BYTES: u64 = 60 * 1024 * 1024;
const CACHE_GRACE: Duration = Duration::from_secs(24 * 60 * 60);
const GITHUB_DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(15 * 60);
const GITHUB_DOWNLOAD_IDLE_TIMEOUT: Duration = Duration::from_secs(60);

pub(crate) struct GithubGames {
    client: reqwest::Client,
    imports: Semaphore,
}

#[derive(Debug, Deserialize)]
struct GithubAccount {
    id: i64,
    #[serde(rename = "type")]
    kind: String,
}

#[derive(Debug, Deserialize)]
struct GithubRepo {
    id: i64,
    full_name: String,
    owner: GithubAccount,
    visibility: String,
}

impl GithubRepo {
    fn belongs_to(&self, owner_id: i64) -> bool {
        self.visibility == "public" && self.owner.kind == "User" && self.owner.id == owner_id
    }
}

#[derive(Debug, Deserialize, Serialize)]
struct ReleaseAsset {
    id: i64,
    name: String,
    size: u64,
    state: String,
    #[serde(skip_serializing)]
    digest: Option<String>,
}

impl ReleaseAsset {
    fn is_game_zip(&self) -> bool {
        self.state == "uploaded"
            && self.size > 0
            && self.size <= MAX_RELEASE_ZIP_BYTES
            && self.name.to_ascii_lowercase().ends_with(".zip")
    }
}

#[derive(Debug, Deserialize)]
struct Release {
    assets: Vec<ReleaseAsset>,
}

#[derive(Debug, FromRow, Serialize)]
struct Repository {
    #[serde(skip)]
    user_id: Uuid,
    #[serde(skip)]
    repo_id: i64,
    #[serde(skip)]
    github_owner_id: i64,
    full_name: String,
    available: bool,
    #[serde(skip)]
    missing_since: Option<DateTime<Utc>>,
}

#[derive(Debug, FromRow)]
struct Game {
    bundle_id: Option<Uuid>,
    updated_at: DateTime<Utc>,
}

#[derive(Debug, FromRow, Serialize)]
struct Version {
    #[serde(skip)]
    bundle_id: Uuid,
    #[serde(skip)]
    repo_id: Option<i64>,
    #[serde(skip)]
    asset_id: Option<i64>,
    #[serde(skip)]
    sha256: Option<String>,
    asset_name: Option<String>,
    retired_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Serialize)]
struct Versions {
    current: Option<Version>,
    previous: Option<Version>,
}

#[derive(Debug, Deserialize)]
struct BindRepository {
    repository: String,
}

#[derive(Debug, Deserialize)]
struct ReleaseTag {
    tag: String,
}

#[derive(Debug, Deserialize)]
struct ImportRelease {
    asset_id: i64,
}

fn valid_repo_component(value: &str, max_len: usize) -> bool {
    (1..=max_len).contains(&value.len())
        && value != "."
        && value != ".."
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
}

fn repo_name(input: &str) -> Option<(&str, &str)> {
    let input = input.trim();
    let path = input.strip_prefix("https://github.com/").unwrap_or(input);
    let (owner, repo) = path.trim_end_matches('/').split_once('/')?;
    let repo = repo.strip_suffix(".git").unwrap_or(repo);
    (valid_repo_component(owner, 39) && valid_repo_component(repo, 100)).then_some((owner, repo))
}

fn asset_download_url(owner: &str, name: &str, asset_id: i64) -> Option<Url> {
    if !valid_repo_component(owner, 39) || !valid_repo_component(name, 100) {
        return None;
    }
    let id = asset_id.to_string();
    let mut url = Url::parse(GITHUB_API).ok()?;
    url.path_segments_mut().ok()?.pop_if_empty().extend([
        "repos",
        owner,
        name,
        "releases",
        "assets",
        id.as_str(),
    ]);
    Some(url)
}

fn github_download_host(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && matches!(
            url.host_str(),
            Some(
                "github.com"
                    | "api.github.com"
                    | "release-assets.githubusercontent.com"
                    | "objects.githubusercontent.com"
            )
        )
}

fn github_unavailable() -> AppError {
    AppError::new(
        StatusCode::BAD_GATEWAY,
        "GitHub 暂时无法访问或请求达到上限，请稍后重试",
    )
}

impl GithubGames {
    pub(crate) fn new() -> Result<Self, reqwest::Error> {
        let client = reqwest::Client::builder()
            .user_agent("BUPT-GMC-4399/games-hub")
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(45))
            .read_timeout(GITHUB_DOWNLOAD_IDLE_TIMEOUT)
            .redirect(reqwest::redirect::Policy::custom(|attempt| {
                if attempt.previous().len() < 5 && github_download_host(attempt.url()) {
                    attempt.follow()
                } else {
                    attempt.error("unexpected GitHub redirect")
                }
            }))
            .build()?;
        Ok(Self {
            client,
            imports: Semaphore::new(1),
        })
    }

    async fn get<T: DeserializeOwned>(&self, segments: &[&str]) -> AppResult<Option<T>> {
        let mut url = Url::parse(GITHUB_API).expect("valid GitHub API URL");
        url.path_segments_mut()
            .expect("GitHub API URL has path segments")
            .pop_if_empty()
            .extend(segments);
        let response = self
            .client
            .get(url)
            .header("Accept", "application/vnd.github+json")
            .timeout(Duration::from_secs(10))
            .send()
            .await
            .map_err(|_| github_unavailable())?;
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(None);
        }
        let response = response
            .error_for_status()
            .map_err(|_| github_unavailable())?;
        response
            .json()
            .await
            .map(Some)
            .map_err(|_| github_unavailable())
    }

    async fn repository(&self, id: i64) -> AppResult<Option<GithubRepo>> {
        self.get(&["repositories", &id.to_string()]).await
    }

    async fn download(
        &self,
        owner: &str,
        name: &str,
        asset: &ReleaseAsset,
        games_dir: PathBuf,
    ) -> AppResult<(GameUpload, String)> {
        // Download through the GitHub API asset endpoint instead of
        // browser_download_url so the initial request never depends on
        // resolving github.com; the API redirects to signed asset storage.
        let url = asset_download_url(owner, name, asset.id).ok_or_else(github_unavailable)?;
        if !github_download_host(&url) || url.host_str() != Some("api.github.com") {
            return Err(github_unavailable());
        }
        let mut response = self
            .client
            .get(url)
            .header("Accept", "application/octet-stream")
            .timeout(GITHUB_DOWNLOAD_TIMEOUT)
            .send()
            .await
            .and_then(reqwest::Response::error_for_status)
            .map_err(|_| github_unavailable())?;
        let file = tokio::task::spawn_blocking(move || tempfile::tempfile_in(games_dir))
            .await
            .map_err(AppError::internal)??;
        let mut file = BufWriter::new(tokio::fs::File::from_std(file));
        let mut bytes = 0u64;
        let mut sha256 = Sha256::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| github_unavailable())? {
            bytes += chunk.len() as u64;
            if bytes > MAX_RELEASE_ZIP_BYTES {
                return Err(AppError::bad_request("ZIP 文件超过 60 MiB"));
            }
            sha256.update(&chunk);
            file.write_all(&chunk).await?;
        }
        let digest = hex::encode(sha256.finalize());
        if bytes != asset.size
            || asset
                .digest
                .as_ref()
                .is_some_and(|expected| expected != &format!("sha256:{digest}"))
        {
            return Err(AppError::conflict("附件内容已变化，请重新查询 Release"));
        }
        file.flush().await?;
        Ok((
            GameUpload::Zip {
                file: file.into_inner().into_std().await,
                bytes,
            },
            digest,
        ))
    }
}

async fn linked_owner(conn: &mut PgConnection, user_id: Uuid) -> AppResult<i64> {
    sqlx::query_scalar::<_, Option<i64>>("SELECT github_id FROM users WHERE id = $1 FOR UPDATE")
        .bind(user_id)
        .fetch_optional(conn)
        .await?
        .flatten()
        .ok_or_else(|| AppError::forbidden("请先在账号设置中绑定 GitHub"))
}

async fn binding(conn: &mut PgConnection, user_id: Uuid) -> AppResult<Option<Repository>> {
    Ok(
        sqlx::query_as("SELECT * FROM github_game_repositories WHERE user_id = $1")
            .bind(user_id)
            .fetch_optional(conn)
            .await?,
    )
}

async fn verified_repo(state: &AppState, user_id: Uuid) -> AppResult<GithubRepo> {
    let binding = binding(&mut *state.db.acquire().await?, user_id)
        .await?
        .filter(|repo| repo.available)
        .ok_or_else(|| AppError::bad_request("请先绑定可用的作品仓库"))?;
    state
        .github_games
        .repository(binding.repo_id)
        .await?
        .filter(|repo| repo.id == binding.repo_id && repo.belongs_to(binding.github_owner_id))
        .ok_or_else(|| AppError::forbidden("作品仓库已不可用，请重新绑定"))
}

#[handler]
pub async fn get_repository(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
) -> AppResult<Json<Option<Repository>>> {
    let user = require_user(state, jar).await?;
    Ok(Json(
        binding(&mut *state.db.acquire().await?, user.id).await?,
    ))
}

#[handler]
pub async fn bind_repository(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    Json(req): Json<BindRepository>,
) -> AppResult<Json<Repository>> {
    let user = require_user(state, jar).await?;
    if user.github_login.is_none() {
        return Err(AppError::forbidden("请先在账号设置中绑定 GitHub"));
    }
    let (owner, name) = repo_name(&req.repository)
        .ok_or_else(|| AppError::bad_request("请输入 GitHub 仓库链接或 owner/repo"))?;
    let repo = state
        .github_games
        .get::<GithubRepo>(&["repos", owner, name])
        .await?
        .ok_or_else(|| AppError::not_found("找不到公开的 GitHub 仓库"))?;
    let mut tx = state.db.begin().await?;
    let owner_id = linked_owner(&mut tx, user.id).await?;
    if !repo.belongs_to(owner_id) {
        return Err(AppError::forbidden("只能绑定自己 GitHub 账号下的公开仓库"));
    }
    let saved = sqlx::query_as::<_, Repository>(
        "INSERT INTO github_game_repositories (user_id, repo_id, github_owner_id, full_name)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (user_id) DO UPDATE SET full_name = EXCLUDED.full_name,
            available = TRUE, missing_since = NULL, checked_at = NOW()
         WHERE github_game_repositories.repo_id = EXCLUDED.repo_id
         RETURNING *",
    )
    .bind(user.id)
    .bind(repo.id)
    .bind(owner_id)
    .bind(repo.full_name)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::conflict("请先解绑原作品仓库"))?;
    tx.commit().await?;
    tracing::info!(event = "github_game_repository_bound", repo_id = repo.id);
    Ok(Json(saved))
}

async fn unpublish_repository(
    conn: &mut PgConnection,
    user_id: Uuid,
    repo_id: i64,
) -> AppResult<u64> {
    Ok(sqlx::query(
        "UPDATE games g SET status = 'draft', updated_at = clock_timestamp()
         WHERE g.author_id = $1 AND g.status = 'published'
           AND EXISTS (SELECT 1 FROM game_bundle_versions v WHERE v.bundle_id = g.bundle_id AND v.repo_id = $2)",
    )
    .bind(user_id)
    .bind(repo_id)
    .execute(conn)
    .await?
    .rows_affected())
}

pub(crate) async fn detach_repository(conn: &mut PgConnection, user_id: Uuid) -> AppResult<()> {
    let repo_id = sqlx::query_scalar::<_, i64>(
        "DELETE FROM github_game_repositories WHERE user_id = $1 RETURNING repo_id",
    )
    .bind(user_id)
    .fetch_optional(&mut *conn)
    .await?;
    if let Some(repo_id) = repo_id {
        let count = unpublish_repository(conn, user_id, repo_id).await?;
        tracing::info!(
            event = "github_game_repository_unbound",
            repo_id,
            unpublished = count
        );
    }
    Ok(())
}

#[handler]
pub async fn unbind_repository(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
) -> AppResult<StatusCode> {
    let user = require_user(state, jar).await?;
    let mut tx = state.db.begin().await?;
    sqlx::query("SELECT id FROM users WHERE id = $1 FOR UPDATE")
        .bind(user.id)
        .execute(&mut *tx)
        .await?;
    detach_repository(&mut tx, user.id).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[handler]
pub async fn release_assets(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    Query(req): Query<ReleaseTag>,
) -> AppResult<Json<Vec<ReleaseAsset>>> {
    let user = require_user(state, jar).await?;
    let tag = req.tag.trim();
    if tag.is_empty()
        || tag.len() > 255
        || tag.chars().any(char::is_control)
        || matches!(tag, "." | "..")
    {
        return Err(AppError::bad_request("请输入 GitHub Release 标签"));
    }
    let repo = verified_repo(state, user.id).await?;
    let (owner, name) = repo_name(&repo.full_name).ok_or_else(github_unavailable)?;
    let release = state
        .github_games
        .get::<Release>(&["repos", owner, name, "releases", "tags", tag])
        .await?
        .ok_or_else(|| AppError::not_found("找不到这个 Release，请检查标签和发布状态"))?;
    Ok(Json(
        release
            .assets
            .into_iter()
            .filter(ReleaseAsset::is_game_zip)
            .collect(),
    ))
}

async fn owned_game(conn: &mut PgConnection, user_id: Uuid, game_id: Uuid) -> AppResult<Game> {
    sqlx::query_as(
        "SELECT bundle_id, updated_at FROM games WHERE id = $1 AND author_id = $2 FOR UPDATE",
    )
    .bind(game_id)
    .bind(user_id)
    .fetch_optional(conn)
    .await?
    .ok_or_else(|| AppError::not_found("找不到作品"))
}

async fn game_versions(conn: &mut PgConnection, game_id: Uuid) -> AppResult<Versions> {
    let rows: Vec<Version> = sqlx::query_as(
        "SELECT v.bundle_id, v.repo_id, v.asset_id, v.sha256, v.asset_name, v.retired_at
         FROM game_bundle_versions v JOIN games g ON g.id = v.game_id
         WHERE v.game_id = $1 AND (v.bundle_id = g.bundle_id OR v.retired_at > NOW() - INTERVAL '7 days')",
    )
    .bind(game_id)
    .fetch_all(&mut *conn)
    .await?;
    let mut current = None;
    let mut previous = None;
    for version in rows {
        if version.retired_at.is_some() {
            previous = Some(version);
        } else {
            current = Some(version);
        }
    }
    Ok(Versions { current, previous })
}

#[handler]
pub async fn versions(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    Path(game_id): Path<Uuid>,
) -> AppResult<Json<Versions>> {
    let user = require_user(state, jar).await?;
    let mut conn = state.db.acquire().await?;
    let owner = sqlx::query_scalar::<_, Uuid>("SELECT author_id FROM games WHERE id = $1")
        .bind(game_id)
        .fetch_optional(&mut *conn)
        .await?;
    if owner != Some(user.id) {
        return Err(AppError::not_found("找不到作品"));
    }
    Ok(Json(game_versions(&mut conn, game_id).await?))
}

pub(crate) async fn ensure_publishable(
    conn: &mut PgConnection,
    bundle_id: Uuid,
    user_id: Uuid,
) -> AppResult<()> {
    let blocked: bool = sqlx::query_scalar(
        "SELECT EXISTS (
            SELECT 1 FROM game_bundle_versions v WHERE v.bundle_id = $1 AND v.repo_id IS NOT NULL
              AND NOT EXISTS (
                SELECT 1 FROM github_game_repositories r JOIN users u ON u.id = r.user_id
                WHERE r.repo_id = v.repo_id AND r.user_id = $2
                  AND r.available AND r.github_owner_id = u.github_id
              )
         )",
    )
    .bind(bundle_id)
    .bind(user_id)
    .fetch_one(conn)
    .await?;
    if blocked {
        return Err(AppError::conflict(
            "请重新绑定作品的 GitHub 仓库，或上传新的作品包",
        ));
    }
    Ok(())
}

/// Records the current bundle as the only version eligible for rollback.
pub(crate) async fn retire_current(
    conn: &mut PgConnection,
    game_id: Uuid,
    next: Uuid,
) -> AppResult<()> {
    sqlx::query(
        "DELETE FROM game_bundle_versions
         WHERE game_id = $1 AND bundle_id <> $2
           AND bundle_id IS DISTINCT FROM (SELECT bundle_id FROM games WHERE id = $1)",
    )
    .bind(game_id)
    .bind(next)
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        "INSERT INTO game_bundle_versions (bundle_id, game_id, kind, entry_file, file_size_bytes, retired_at)
         SELECT bundle_id, id, kind, entry_file, file_size_bytes, clock_timestamp()
         FROM games WHERE id = $1 AND bundle_id IS NOT NULL AND bundle_id <> $2
         ON CONFLICT (bundle_id) DO UPDATE SET retired_at = clock_timestamp()",
    )
    .bind(game_id)
    .bind(next)
    .execute(conn)
    .await?;
    Ok(())
}

async fn activate_version(conn: &mut PgConnection, game_id: Uuid, next: Uuid) -> AppResult<()> {
    retire_current(conn, game_id, next).await?;
    sqlx::query(
        "UPDATE games g SET bundle_id = v.bundle_id, kind = v.kind, entry_file = v.entry_file,
           file_size_bytes = v.file_size_bytes, status = 'published', updated_at = clock_timestamp()
         FROM game_bundle_versions v WHERE g.id = $1 AND v.bundle_id = $2 AND v.game_id = g.id",
    )
    .bind(game_id)
    .bind(next)
    .execute(&mut *conn)
    .await?;
    sqlx::query("UPDATE game_bundle_versions SET retired_at = NULL WHERE bundle_id = $1")
        .bind(next)
        .execute(conn)
        .await?;
    Ok(())
}

#[handler]
pub async fn import_release(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    Path(game_id): Path<Uuid>,
    Json(req): Json<ImportRelease>,
) -> AppResult<StatusCode> {
    let user = require_user(state, jar).await?;
    let started = Instant::now();
    let _slot = state.github_games.imports.try_acquire().map_err(|_| {
        AppError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "另一份作品正在导入，请稍后重试",
        )
    })?;
    let result = import_game(state, user.id, game_id, req.asset_id).await;
    let elapsed_ms = started.elapsed().as_millis();
    if let Err(err) = &result {
        use poem::error::ResponseError;
        tracing::warn!(event = "github_game_import_failed", %game_id, asset_id = req.asset_id, %elapsed_ms, status = %err.status());
    } else {
        tracing::info!(event = "github_game_imported", %game_id, asset_id = req.asset_id, %elapsed_ms);
    }
    result.map(|()| StatusCode::NO_CONTENT)
}

async fn import_game(
    state: &AppState,
    user_id: Uuid,
    game_id: Uuid,
    asset_id: i64,
) -> AppResult<()> {
    let snapshot = owned_game(&mut *state.db.acquire().await?, user_id, game_id).await?;
    let repo = verified_repo(state, user_id).await?;
    let (owner, name) = repo_name(&repo.full_name).ok_or_else(github_unavailable)?;
    let asset = state
        .github_games
        .get::<ReleaseAsset>(&[
            "repos",
            owner,
            name,
            "releases",
            "assets",
            &asset_id.to_string(),
        ])
        .await?
        .filter(|asset| asset.id == asset_id && asset.is_game_zip())
        .ok_or_else(|| AppError::bad_request("请选择该仓库中不超过 60 MiB 的 Release ZIP 附件"))?;
    let existing = game_versions(&mut *state.db.acquire().await?, game_id)
        .await?
        .current
        .filter(|version| version.repo_id == Some(repo.id) && version.asset_id == Some(asset.id));
    let cached = match existing {
        Some(version) => {
            tokio::fs::try_exists(state.games_dir().join(version.bundle_id.to_string()))
                .await?
                .then_some(version)
        }
        None => None,
    };
    let remote_digest = asset
        .digest
        .as_deref()
        .and_then(|value| value.strip_prefix("sha256:"));
    let (bundle_id, stored) = if let Some(version) = cached.as_ref().filter(|version| {
        remote_digest.is_some_and(|digest| version.sha256.as_deref() == Some(digest))
    }) {
        (version.bundle_id, None)
    } else {
        let (upload, digest) = state
            .github_games
            .download(owner, name, &asset, state.games_dir())
            .await?;
        if let Some(version) = cached.filter(|version| version.sha256.as_deref() == Some(&digest)) {
            (version.bundle_id, None)
        } else {
            let id = Uuid::new_v4();
            let dir = state.games_dir().join(id.to_string());
            let bundle = tokio::task::spawn_blocking(move || store_game_bundle(upload, &dir))
                .await
                .map_err(AppError::internal)??;
            (id, Some((bundle, digest)))
        }
    };

    let mut tx = state.db.begin().await?;
    let owner_id = linked_owner(&mut tx, user_id).await?;
    let binding_id: Option<i64> = sqlx::query_scalar(
        "SELECT repo_id FROM github_game_repositories
         WHERE user_id = $1 AND github_owner_id = $2 AND available FOR UPDATE",
    )
    .bind(user_id)
    .bind(owner_id)
    .fetch_optional(&mut *tx)
    .await?;
    if binding_id != Some(repo.id) || !repo.belongs_to(owner_id) {
        return Err(AppError::conflict("仓库绑定已改变，请重新导入"));
    }
    let game = owned_game(&mut tx, user_id, game_id).await?;
    if game.updated_at != snapshot.updated_at || game.bundle_id != snapshot.bundle_id {
        return Err(AppError::conflict("作品在导入期间已更新，请重试"));
    }
    if let Some((bundle, digest)) = stored {
        sqlx::query(
            "INSERT INTO game_bundle_versions
             (game_id, bundle_id, kind, entry_file, file_size_bytes, repo_id, asset_id, asset_name, sha256)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
        )
        .bind(game_id)
        .bind(bundle_id)
        .bind(bundle.kind)
        .bind(bundle.entry_file)
        .bind(bundle.file_size_bytes)
        .bind(repo.id)
        .bind(asset.id)
        .bind(asset.name)
        .bind(digest)
        .execute(&mut *tx)
        .await?;
    }
    if game.bundle_id == Some(bundle_id) {
        sqlx::query(
            "UPDATE games SET status = 'published', updated_at = clock_timestamp() WHERE id = $1",
        )
        .bind(game_id)
        .execute(&mut *tx)
        .await?;
    } else {
        activate_version(&mut tx, game_id, bundle_id).await?;
    }
    tx.commit().await?;
    Ok(())
}

#[handler]
pub async fn rollback(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    Path(game_id): Path<Uuid>,
) -> AppResult<StatusCode> {
    let user = require_user(state, jar).await?;
    let mut tx = state.db.begin().await?;
    sqlx::query("SELECT repo_id FROM github_game_repositories WHERE user_id = $1 FOR UPDATE")
        .bind(user.id)
        .execute(&mut *tx)
        .await?;
    owned_game(&mut tx, user.id, game_id).await?;
    let previous = sqlx::query_scalar::<_, Uuid>(
        "SELECT bundle_id FROM game_bundle_versions WHERE game_id = $1
           AND retired_at > NOW() - INTERVAL '7 days' FOR UPDATE",
    )
    .bind(game_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::not_found("暂无可回滚的版本"))?;
    let conflicts: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM games g JOIN game_bundle_versions v ON v.game_id = g.id
         WHERE v.bundle_id = $1 AND v.kind = 'windows_exe' AND g.windows_bundle_id IS NOT NULL)",
    )
    .bind(previous)
    .fetch_one(&mut *tx)
    .await?;
    if conflicts {
        return Err(AppError::conflict(
            "回滚到独立 EXE 前，请先移除当前的 Windows 附件",
        ));
    }
    ensure_publishable(&mut tx, previous, user.id).await?;
    if !tokio::fs::try_exists(state.games_dir().join(previous.to_string())).await? {
        return Err(AppError::not_found("回滚包体已不可用"));
    }
    activate_version(&mut tx, game_id, previous).await?;
    tx.commit().await?;
    tracing::info!(event = "github_game_rollback", %game_id, %previous);
    Ok(StatusCode::NO_CONTENT)
}

async fn check_repositories(state: &AppState) -> AppResult<()> {
    let due = sqlx::query_as::<_, Repository>(
        "SELECT * FROM github_game_repositories WHERE available
           AND checked_at <= NOW() - CASE WHEN missing_since IS NULL
               THEN INTERVAL '1 day' ELSE INTERVAL '1 hour' END
         ORDER BY checked_at LIMIT 20",
    )
    .fetch_all(&state.db)
    .await?;
    for binding in due {
        let remote = match state.github_games.repository(binding.repo_id).await {
            Ok(remote) => remote,
            Err(_) => {
                tracing::warn!(
                    event = "github_game_repository_check_unavailable",
                    repo_id = binding.repo_id
                );
                break;
            }
        };
        let full_name = remote
            .as_ref()
            .filter(|repo| repo.id == binding.repo_id && repo.belongs_to(binding.github_owner_id))
            .map(|repo| repo.full_name.as_str());
        let unavailable =
            full_name.is_none() && (remote.is_some() || binding.missing_since.is_some());
        let mut tx = state.db.begin().await?;
        let updated = sqlx::query(
            "UPDATE github_game_repositories SET checked_at = NOW(), available = $3,
               full_name = COALESCE($4, full_name),
               missing_since = CASE WHEN $4 IS NOT NULL THEN NULL ELSE COALESCE(missing_since, NOW()) END
             WHERE user_id = $1 AND repo_id = $2 AND available
               AND checked_at <= NOW() - CASE WHEN missing_since IS NULL
                   THEN INTERVAL '1 day' ELSE INTERVAL '1 hour' END",
        )
        .bind(binding.user_id)
        .bind(binding.repo_id)
        .bind(!unavailable)
        .bind(full_name)
        .execute(&mut *tx)
        .await?
        .rows_affected();
        if updated > 0 && unavailable {
            let count = unpublish_repository(&mut tx, binding.user_id, binding.repo_id).await?;
            tracing::info!(
                event = "github_game_repository_unavailable",
                repo_id = binding.repo_id,
                unpublished = count
            );
        }
        tx.commit().await?;
    }
    Ok(())
}

async fn clean_retired_bundles(state: &AppState) -> AppResult<()> {
    sqlx::query(
        "DELETE FROM game_bundle_versions v WHERE v.retired_at <= NOW() - INTERVAL '7 days'
           AND NOT EXISTS (SELECT 1 FROM games g WHERE g.bundle_id = v.bundle_id)",
    )
    .execute(&state.db)
    .await?;
    let mut entries = tokio::fs::read_dir(state.games_dir()).await?;
    let mut removed = 0;
    while let Some(entry) = entries.next_entry().await? {
        if !entry.file_type().await?.is_dir() {
            continue;
        }
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        let (id, temporary) = match name.strip_prefix(".tmp-") {
            Some(id) => (Uuid::parse_str(id), true),
            None => (Uuid::parse_str(name), false),
        };
        let Ok(id) = id else { continue };
        let age = entry
            .metadata()
            .await
            .and_then(|metadata| metadata.modified())
            .ok()
            .and_then(|modified| modified.elapsed().ok());
        if age.is_none_or(|age| age < CACHE_GRACE) {
            continue;
        }
        let referenced: bool = if temporary {
            false
        } else {
            sqlx::query_scalar(
                "SELECT EXISTS(SELECT 1 FROM games WHERE bundle_id = $1 OR windows_bundle_id = $1)
                    OR EXISTS(SELECT 1 FROM game_bundle_versions WHERE bundle_id = $1)",
            )
            .bind(id)
            .fetch_one(&state.db)
            .await?
        };
        if !referenced {
            match tokio::fs::remove_dir_all(entry.path()).await {
                Ok(()) => removed += 1,
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
                Err(err) => {
                    tracing::warn!(event = "game_bundle_cleanup_failed", bundle_id = %id, %err)
                }
            }
        }
    }
    tracing::info!(event = "game_bundle_cleanup_finished", removed);
    Ok(())
}

pub(crate) async fn maintain(state: AppState) {
    let mut interval = tokio::time::interval(Duration::from_secs(60 * 60));
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        interval.tick().await;
        let run_id = Uuid::new_v4();
        use tracing::Instrument;
        async {
            if let Err(err) = check_repositories(&state).await {
                tracing::warn!(event = "github_game_repository_checks_failed", %err);
            }
            if let Err(err) = clean_retired_bundles(&state).await {
                tracing::warn!(event = "game_bundle_cleanup_scan_failed", %err);
            }
        }
        .instrument(tracing::info_span!("github_game_maintenance", %run_id))
        .await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_a_github_repository_name() {
        assert_eq!(
            repo_name(" https://github.com/creator/games.git "),
            Some(("creator", "games"))
        );
        assert_eq!(repo_name("creator/my.games"), Some(("creator", "my.games")));
        assert_eq!(repo_name("https://github.com/creator/games/releases"), None);
        assert_eq!(repo_name("https://example.com/creator/games"), None);
        assert_eq!(repo_name("creator/%2e%2e"), None);
    }

    #[test]
    fn asset_download_uses_github_api_endpoint() {
        let url = asset_download_url("creator", "my.games", 42).expect("valid asset URL");
        assert_eq!(
            url.as_str(),
            "https://api.github.com/repos/creator/my.games/releases/assets/42"
        );
        assert!(github_download_host(&url));
        assert!(asset_download_url("creator", "../escape", 42).is_none());
    }

    #[test]
    fn download_redirects_stay_on_github_https() {
        assert!(github_download_host(
            &Url::parse("https://release-assets.githubusercontent.com/sample").unwrap()
        ));
        assert!(!github_download_host(
            &Url::parse("https://github.com.example.com/sample").unwrap()
        ));
        assert!(!github_download_host(
            &Url::parse("http://github.com/sample").unwrap()
        ));
    }

    #[sqlx::test(migrations = "./migrations")]
    #[ignore = "requires a local PostgreSQL DATABASE_URL"]
    async fn publishes_rolls_back_and_unpublishes_with_repository_binding(db: sqlx::PgPool) {
        let mut tx = db.begin().await.unwrap();
        let user_id = Uuid::new_v4();
        let game_id = Uuid::new_v4();
        let manual_bundle = Uuid::new_v4();
        let github_bundle = Uuid::new_v4();
        sqlx::query(
            "INSERT INTO users (id, username, display_name, password_hash, github_id)
             VALUES ($1, 'fixture', 'Fixture', 'unused', 21)",
        )
        .bind(user_id)
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO github_game_repositories (user_id, repo_id, github_owner_id, full_name)
             VALUES ($1, 42, 21, 'fixture/games')",
        )
        .bind(user_id)
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO games (id, author_id, bundle_id, slug, title, kind, entry_file)
             VALUES ($1, $2, $3, 'fixture', 'Fixture', 'single_html', 'index.html')",
        )
        .bind(game_id)
        .bind(user_id)
        .bind(manual_bundle)
        .execute(&mut *tx)
        .await
        .unwrap();
        let windows = Uuid::new_v4();
        sqlx::query(
            "UPDATE games SET windows_bundle_id = $2, windows_entry_file = repeat('b', 64) || '.exe',
                    windows_size_bytes = 512 WHERE id = $1",
        )
        .bind(game_id)
        .bind(windows)
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO game_bundle_versions
                 (game_id, bundle_id, kind, entry_file, file_size_bytes, repo_id, asset_id, asset_name, sha256)
             VALUES ($1, $2, 'zip_bundle', 'index.html', 10, 42, 7, 'fixture.zip', $3)",
        )
        .bind(game_id)
        .bind(github_bundle)
        .bind("a".repeat(64))
        .execute(&mut *tx)
        .await
        .unwrap();

        activate_version(&mut tx, game_id, github_bundle)
            .await
            .unwrap();
        let published = game_versions(&mut tx, game_id).await.unwrap();
        assert_eq!(published.current.unwrap().bundle_id, github_bundle);
        assert_eq!(published.previous.unwrap().bundle_id, manual_bundle);
        ensure_publishable(&mut tx, github_bundle, user_id)
            .await
            .unwrap();

        activate_version(&mut tx, game_id, manual_bundle)
            .await
            .unwrap();
        let rolled_back = game_versions(&mut tx, game_id).await.unwrap();
        assert_eq!(rolled_back.current.unwrap().bundle_id, manual_bundle);
        assert_eq!(rolled_back.previous.unwrap().bundle_id, github_bundle);
        let attachment: Uuid =
            sqlx::query_scalar("SELECT windows_bundle_id FROM games WHERE id = $1")
                .bind(game_id)
                .fetch_one(&mut *tx)
                .await
                .unwrap();
        assert_eq!(attachment, windows);
        activate_version(&mut tx, game_id, github_bundle)
            .await
            .unwrap();
        detach_repository(&mut tx, user_id).await.unwrap();
        assert!(
            ensure_publishable(&mut tx, github_bundle, user_id)
                .await
                .is_err()
        );
        let (status, bundle_id, slug): (String, Uuid, String) =
            sqlx::query_as("SELECT status, bundle_id, slug FROM games WHERE id = $1")
                .bind(game_id)
                .fetch_one(&mut *tx)
                .await
                .unwrap();
        assert_eq!(
            (status.as_str(), bundle_id, slug.as_str()),
            ("draft", github_bundle, "fixture")
        );
        sqlx::query("UPDATE game_bundle_versions SET retired_at = NOW() - INTERVAL '8 days' WHERE bundle_id = $1")
            .bind(manual_bundle)
            .execute(&mut *tx)
            .await
            .unwrap();
        tx.commit().await.unwrap();

        let storage = tempfile::tempdir().unwrap();
        let state = AppState {
            db,
            http: reqwest::Client::new(),
            github_games: std::sync::Arc::new(GithubGames::new().unwrap()),
            cfg: std::sync::Arc::new(crate::state::AppConfig {
                data_dir: storage.path().into(),
                frontend_dir: storage.path().into(),
                docs_dir: storage.path().into(),
                cookie_secure: false,
            }),
        };
        std::fs::create_dir(state.games_dir()).unwrap();
        clean_retired_bundles(&state).await.unwrap();
        let remaining: Vec<Uuid> = sqlx::query_scalar("SELECT bundle_id FROM game_bundle_versions")
            .fetch_all(&state.db)
            .await
            .unwrap();
        assert_eq!(remaining, vec![github_bundle]);
    }
}
