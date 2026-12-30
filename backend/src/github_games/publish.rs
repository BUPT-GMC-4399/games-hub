//! One-way publication. The server remains authoritative even when GitHub is offline.
use std::time::Duration;

use poem::{
    handler,
    web::{Data, Json, Path, cookie::CookieJar},
};
use serde::Serialize;
use sqlx::{FromRow, PgPool};
use uuid::Uuid;

use super::{Organization, managed, organization::Error, package::Build};
use crate::{
    auth::require_user,
    error::{AppError, AppResult},
    state::AppState,
};

#[cfg(test)]
mod tests;

#[derive(Serialize)]
pub(crate) struct Publication {
    status: &'static str,
    release_url: Option<String>,
    can_rollback: bool,
}

#[derive(FromRow)]
struct Summary {
    can_rollback: bool,
    eligible: bool,
    phase: Option<String>,
    full_name: Option<String>,
    id: Option<Uuid>,
    published: bool,
    retrying: bool,
}

#[handler]
pub(crate) async fn publication(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    Path(game_id): Path<Uuid>,
) -> AppResult<Json<Publication>> {
    let user = require_user(state, jar).await?;
    Ok(Json(summary(state, user.id, game_id).await?))
}

async fn summary(state: &AppState, author: Uuid, game_id: Uuid) -> AppResult<Publication> {
    let info: Summary = sqlx::query_as(
        "SELECT EXISTS (SELECT 1 FROM game_bundle_versions v WHERE v.game_id=g.id
             AND v.retired_at > NOW() - INTERVAL '7 days'
             AND (v.kind <> 'windows_exe' OR g.windows_bundle_id IS NULL)) AS can_rollback,
             s.game_id IS NOT NULL AS eligible, s.phase, s.full_name, p.id,
             p.published_at IS NOT NULL AS published, COALESCE(p.attempts,0)>0 AS retrying
         FROM games g LEFT JOIN github_release_sources s ON s.game_id=g.id
         LEFT JOIN github_game_publications p USING(game_id,repo_id,version_key)
         WHERE g.id=$1 AND g.author_id=$2",
    )
    .bind(game_id)
    .bind(author)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::not_found("找不到作品"))?;
    let mut release_url = None;
    let status = if !state.github_games.enabled() || !info.eligible {
        "inactive"
    } else if info.published {
        if matches!(info.phase.as_deref(), Some("ready" | "invited"))
            && let (Some(repo), Some(id)) = (info.full_name, info.id)
        {
            release_url = Some(format!("https://github.com/{repo}/releases/tag/hub-{id}"));
        }
        "published"
    } else if info.retrying || matches!(info.phase.as_deref(), Some("failed" | "conflict")) {
        "retrying"
    } else {
        "pending"
    };
    Ok(Publication {
        status,
        release_url,
        can_rollback: info.can_rollback,
    })
}

async fn discover(db: &PgPool) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO github_game_publications (game_id,repo_id,version_key)
         SELECT s.game_id,s.repo_id,s.version_key FROM github_release_sources s
         WHERE s.repo_id IS NOT NULL AND s.phase <> 'conflict'
           AND NOT EXISTS (SELECT 1 FROM github_game_publications p
              WHERE (p.game_id,p.repo_id,p.version_key)=(s.game_id,s.repo_id,s.version_key))
         ON CONFLICT DO NOTHING",
    )
    .execute(db)
    .await?;
    Ok(())
}

#[derive(FromRow)]
struct Job {
    id: Uuid,
    claim_id: Uuid,
    repo_id: i64,
    release_id: Option<i64>,
    author_id: Uuid,
    username: String,
    title: String,
    #[sqlx(flatten)]
    build: Build,
}

// Never hold a game or database lock during compression or an upload. A
// crashed worker's claim expires, and the next worker reuses its release.
async fn claim(db: &PgPool) -> Result<Option<Job>, sqlx::Error> {
    sqlx::query_as(
        "WITH candidate AS (
             SELECT p.id, s.* FROM github_game_publications p
             JOIN github_release_sources s USING(game_id,repo_id,version_key)
             WHERE p.published_at IS NULL AND p.next_attempt_at <= NOW() AND s.phase <> 'conflict'
             ORDER BY p.next_attempt_at LIMIT 1 FOR UPDATE OF p SKIP LOCKED
         )
         UPDATE github_game_publications p SET claim_id=gen_random_uuid(),
             next_attempt_at=NOW()+INTERVAL '30 minutes'
         FROM candidate c WHERE p.id=c.id RETURNING c.*,p.claim_id,p.release_id",
    )
    .fetch_optional(db)
    .await
}

// Re-check the active build before each outbound write. Changes to visibility,
// the account or the files invalidate the original job without affecting the game.
async fn current(db: &PgPool, claim_id: Uuid) -> Result<bool, sqlx::Error> {
    let updated = sqlx::query(
        "UPDATE github_game_publications p SET next_attempt_at=NOW()+INTERVAL '30 minutes'
         FROM github_release_sources s WHERE p.claim_id=$1 AND p.published_at IS NULL
           AND (p.game_id,p.repo_id,p.version_key)=(s.game_id,s.repo_id,s.version_key)
           AND s.phase <> 'conflict'",
    )
    .bind(claim_id)
    .execute(db)
    .await?;
    Ok(updated.rows_affected() == 1)
}

async fn verify(
    state: &AppState,
    org: &Organization,
    author: Uuid,
    repo: i64,
) -> anyhow::Result<()> {
    if let Err(error) = managed::destination(&state.db, org, author, repo).await {
        if matches!(error, Error::Missing | Error::Conflict) {
            // Trigger reconciliation now instead of waiting for the next hourly check.
            sqlx::query("UPDATE github_game_repositories SET next_attempt_at=NOW()
                WHERE user_id=$1 AND repo_id=$2 AND phase NOT IN ('revoking','detached','conflict')")
                .bind(author).bind(repo).execute(&state.db).await?;
            state.github_games.work.notify_one();
        }
        anyhow::bail!("repository check failed: {error:?}");
    }
    Ok(())
}

async fn publish(state: &AppState, org: &Organization, job: Job) -> anyhow::Result<bool> {
    let db = &state.db;
    verify(state, org, job.author_id, job.repo_id).await?;
    let dir = state.cfg.data_dir.clone();
    let files = tokio::task::spawn_blocking(move || job.build.assets(&dir)).await??;
    if !current(db, job.claim_id).await? {
        return Ok(false);
    }
    let tag = format!("hub-{}", job.id);
    let release = match org
        .prepare_release(&job.username, &tag, &job.title, job.release_id)
        .await
    {
        Ok(release) => release,
        Err(error) => {
            if error == Error::Missing && job.release_id.is_some() {
                sqlx::query("UPDATE github_game_publications SET release_id=NULL WHERE id=$1 AND claim_id=$2")
                    .bind(job.id).bind(job.claim_id).execute(db).await?;
            }
            anyhow::bail!("prepare release failed: {error:?}");
        }
    };
    sqlx::query("UPDATE github_game_publications SET release_id=$3 WHERE id=$1 AND claim_id=$2")
        .bind(job.id)
        .bind(job.claim_id)
        .bind(release.id)
        .execute(db)
        .await?;
    for asset in files {
        if !current(db, job.claim_id).await? {
            return Ok(false);
        }
        org.upload_asset(
            &job.username,
            &release,
            asset.name,
            asset.file,
            &asset.sha256,
        )
        .await
        .map_err(|e| anyhow::anyhow!("upload failed: {e:?}"))?;
    }
    verify(state, org, job.author_id, job.repo_id).await?;
    if !current(db, job.claim_id).await? {
        return Ok(false);
    }
    org.publish_release(&job.username, &release, &tag)
        .await
        .map_err(|e| anyhow::anyhow!("publish failed: {e:?}"))?;
    Ok(true)
}

async fn process_one(state: &AppState, org: &Organization) -> Result<bool, sqlx::Error> {
    let Some(job) = claim(&state.db).await? else {
        return Ok(false);
    };
    let (id, claim_id) = (job.id, job.claim_id);
    let (published, failed) = match publish(state, org, job).await {
        Ok(done) => (done, false),
        Err(err) => {
            tracing::warn!(event="github_release_retry", publication=%id, %err);
            (false, true)
        }
    };
    // Back off from one minute to an hour. A newer build never waits on this timer.
    sqlx::query(
        "UPDATE github_game_publications SET claim_id=NULL,
            published_at=CASE WHEN $3 THEN NOW() END,
            attempts=CASE WHEN $4 THEN attempts+1 ELSE 0 END,
            next_attempt_at=NOW()+CASE WHEN $4 THEN
                LEAST(60, 1 << LEAST(attempts,6))*INTERVAL '1 minute' ELSE INTERVAL '0' END
         WHERE id=$1 AND claim_id=$2",
    )
    .bind(id)
    .bind(claim_id)
    .bind(published)
    .bind(failed)
    .execute(&state.db)
    .await?;
    Ok(true)
}

pub(crate) async fn manage_publications(state: AppState) {
    let Some(org) = &state.github_games.organization else {
        return;
    };
    loop {
        let work: Result<(), sqlx::Error> = async {
            discover(&state.db).await?;
            while process_one(&state, org).await? {}
            Ok(())
        }
        .await;
        if let Err(err) = work {
            tracing::warn!(event="github_publication_worker_failed", %err);
        }
        tokio::select! {
            _ = state.github_games.releases.notified() => {},
            _ = tokio::time::sleep(Duration::from_secs(30)) => {},
        }
    }
}
