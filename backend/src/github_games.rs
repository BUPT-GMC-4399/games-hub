mod managed;
pub(crate) mod org;
mod organization;
mod package;
mod publish;

pub(crate) use managed::{manage_repositories, repository_endpoint};
use organization::Organization;
pub(crate) use publish::{manage_publications, publication};

use std::time::Duration;

use chrono::{DateTime, Utc};
use poem::{
    handler,
    http::StatusCode,
    web::{Data, Path, cookie::CookieJar},
};
use serde::Deserialize;
use sqlx::{FromRow, PgConnection};
use tokio::sync::Notify;
use uuid::Uuid;

use crate::{
    auth::require_user,
    error::{AppError, AppResult},
    state::AppState,
};

const GITHUB_API: &str = "https://api.github.com/";
const CACHE_GRACE: Duration = Duration::from_secs(24 * 60 * 60);

#[derive(Default)]
pub(crate) struct GithubGames {
    pub org: org::Client,
    client: reqwest::Client,
    organization: Option<Organization>,
    work: Notify,
    releases: Notify,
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

fn valid_repo_component(value: &str, max_len: usize) -> bool {
    (1..=max_len).contains(&value.len())
        && value != "."
        && value != ".."
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
}

#[derive(Debug, FromRow)]
struct Game {
    bundle_id: Option<Uuid>,
    updated_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
struct BindRepository {
    repository: String,
}

fn repo_name(input: &str) -> Option<(&str, &str)> {
    let input = input.trim();
    let path = input.strip_prefix("https://github.com/").unwrap_or(input);
    let (owner, repo) = path.trim_end_matches('/').split_once('/')?;
    let repo = repo.strip_suffix(".git").unwrap_or(repo);
    (valid_repo_component(owner, 39) && valid_repo_component(repo, 100)).then_some((owner, repo))
}

fn github_unavailable() -> AppError {
    AppError::new(
        StatusCode::BAD_GATEWAY,
        "GitHub 暂时无法访问或请求达到上限，请稍后重试",
    )
}

async fn linked_owner(conn: &mut PgConnection, user_id: Uuid) -> AppResult<i64> {
    sqlx::query_scalar::<_, Option<i64>>("SELECT github_id FROM users WHERE id = $1 FOR UPDATE")
        .bind(user_id)
        .fetch_optional(conn)
        .await?
        .flatten()
        .ok_or_else(|| AppError::forbidden("请先在账号设置中绑定 GitHub"))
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

pub(crate) async fn ensure_publishable(
    conn: &mut PgConnection,
    bundle_id: Uuid,
    user_id: Uuid,
) -> AppResult<()> {
    let blocked: bool = sqlx::query_scalar(
        "SELECT EXISTS (
        SELECT 1 FROM game_bundle_versions v WHERE v.bundle_id=$1 AND v.org_repo_id IS NOT NULL
          AND NOT EXISTS (
              SELECT 1 FROM github_org_repositories r JOIN users u ON u.id=r.user_id
              WHERE r.repo_id=v.org_repo_id AND r.user_id=$2 AND r.github_id=u.github_id
          )
        )",
    )
    .bind(bundle_id)
    .bind(user_id)
    .fetch_one(conn)
    .await?;
    if blocked {
        return Err(AppError::conflict("请重新关联组织公开仓库或上传新包体"));
    }
    Ok(())
}

impl GithubGames {
    pub(crate) fn from_env() -> anyhow::Result<Self> {
        let mut games = Self {
            client: reqwest::Client::builder()
                .user_agent("BUPT-GMC-4399/games-hub")
                .redirect(reqwest::redirect::Policy::none())
                .connect_timeout(Duration::from_secs(8))
                .read_timeout(Duration::from_secs(45))
                .timeout(Duration::from_secs(60))
                .build()?,
            ..Self::default()
        };
        let token = std::env::var("GITHUB_GAMES_TOKEN").unwrap_or_default();
        if !token.trim().is_empty() {
            let org = std::env::var("GITHUB_GAMES_ORG").unwrap_or_else(|_| "BUPT-GMC-4399".into());
            games.organization = Some(Organization::new(
                org.trim().to_owned(),
                token.trim().to_owned(),
            )?);
        }
        Ok(games)
    }

    pub(crate) fn enabled(&self) -> bool {
        self.organization.is_some()
    }

    pub(crate) fn wake(&self) {
        if self.enabled() {
            self.work.notify_one();
            self.releases.notify_one();
        }
    }
}

// A repository is an outbound copy. Its lifecycle must never take the
// server's playable build offline or change its publication status.
pub(crate) async fn detach_repository(conn: &mut PgConnection, user_id: Uuid) -> AppResult<()> {
    sqlx::query(
        "UPDATE github_game_repositories SET phase = 'revoking', next_attempt_at = NOW()
         WHERE user_id = $1 AND phase <> 'detached'",
    )
    .bind(user_id)
    .execute(conn)
    .await?;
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
         ON CONFLICT (bundle_id) DO UPDATE SET retired_at = clock_timestamp(), auto_sync = FALSE",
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
pub async fn rollback(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    Path(game_id): Path<Uuid>,
) -> AppResult<StatusCode> {
    let user = require_user(state, jar).await?;
    let mut tx = state.db.begin().await?;
    sqlx::query("SELECT repo_id FROM github_org_repositories WHERE user_id=$1 FOR UPDATE")
        .bind(user.id)
        .execute(&mut *tx)
        .await?;
    sqlx::query_scalar::<_, Uuid>("SELECT id FROM games WHERE id=$1 AND author_id=$2 FOR UPDATE")
        .bind(game_id)
        .bind(user.id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| AppError::not_found("找不到作品"))?;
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
    state.github_games.wake();
    tracing::info!(event = "game_bundle_rollback", %game_id, %previous);
    Ok(StatusCode::NO_CONTENT)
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
            if let Err(err) = clean_retired_bundles(&state).await {
                tracing::warn!(event = "game_bundle_cleanup_scan_failed", %err);
            }
            for dir in [state.games_dir(), state.covers_dir()] {
                if let Err(err) = crate::games::clean_partial_uploads(&dir, CACHE_GRACE).await {
                    tracing::warn!(event = "partial_upload_scan_failed", %err);
                }
            }
        }
        .instrument(tracing::info_span!("github_game_maintenance", %run_id))
        .await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[sqlx::test(migrations = "./migrations")]
    #[ignore = "requires a local PostgreSQL DATABASE_URL"]
    async fn server_versions_survive_rollback_and_github_unlink(db: sqlx::PgPool) {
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
            "INSERT INTO github_game_repositories (user_id, repo_id, maintainer_id, org_id, full_name, phase, access_source)
             VALUES ($1, 42, 21, 99, 'studio/fixture', 'ready', 'managed')",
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
        activate_version(&mut tx, game_id, manual_bundle)
            .await
            .unwrap();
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
        let (status, bundle_id, slug): (String, Uuid, String) =
            sqlx::query_as("SELECT status, bundle_id, slug FROM games WHERE id = $1")
                .bind(game_id)
                .fetch_one(&mut *tx)
                .await
                .unwrap();
        assert_eq!(
            (status.as_str(), bundle_id, slug.as_str()),
            ("published", github_bundle, "fixture")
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
            github_games: std::sync::Arc::new(GithubGames::default()),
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
