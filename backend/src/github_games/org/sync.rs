use std::time::Duration;

use hmac::{Hmac, Mac};
use poem::{
    Request, handler,
    http::StatusCode,
    web::{Data, Json, Path, cookie::CookieJar},
};
use serde::Deserialize;
use sha2::Sha256;
use uuid::Uuid;

use super::super::{activate_version, linked_owner, owned_game};
use super::remote;
use crate::{
    auth::require_user,
    error::{AppError, AppResult},
    state::AppState,
    upload_limits::archive_slot,
};

#[derive(Deserialize)]
struct Selection {
    path: String,
    auto_sync: bool,
}

#[derive(Deserialize)]
struct Toggle {
    auto_sync: bool,
}

#[handler]
pub(super) async fn toggle(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    Path(id): Path<Uuid>,
    Json(req): Json<Toggle>,
) -> AppResult<StatusCode> {
    let user = require_user(state, jar).await?;
    let result = sqlx::query(
        "UPDATE game_bundle_versions v SET auto_sync=$3, next_check=now()
      FROM games g JOIN github_org_repositories r ON r.user_id=g.author_id
      JOIN users u ON u.id=r.user_id AND u.github_id=r.github_id
      WHERE g.id=$1 AND g.author_id=$2 AND v.bundle_id=g.bundle_id AND r.repo_id=v.org_repo_id",
    )
    .bind(id)
    .bind(user.id)
    .bind(req.auto_sync)
    .execute(&state.db)
    .await?;
    if result.rows_affected() == 0 {
        return Err(AppError::conflict("请先从组织仓库导入游戏"));
    }
    Ok(StatusCode::NO_CONTENT)
}

#[handler]
pub(super) async fn publish(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    Path(id): Path<Uuid>,
    Json(req): Json<Selection>,
) -> AppResult<StatusCode> {
    let user = require_user(state, jar).await?;
    synchronize(state, user.id, id, req, None).await?;
    Ok(StatusCode::NO_CONTENT)
}

fn changed() -> AppError {
    AppError::conflict("作品或仓库在同步期间已变化，请刷新后重试")
}

async fn synchronize(
    state: &AppState,
    uid: Uuid,
    id: Uuid,
    selection: Selection,
    automatic: Option<Uuid>,
) -> AppResult<()> {
    let _slot = archive_slot()?;
    let before = owned_game(&mut *state.db.acquire().await?, uid, id).await?;
    if automatic.is_some() && automatic != before.bundle_id {
        return Err(changed());
    }
    let (api, repo) = remote(state, uid).await?;
    let (commit, tree) = api.tree(&repo).await?;
    let source = tree.select(commit, &selection.path)?;
    let current = sqlx::query_scalar::<_, Uuid>(
        "SELECT bundle_id FROM game_bundle_versions WHERE
        bundle_id=$1 AND org_repo_id=$2 AND org_path=$3 AND org_digest=$4",
    )
    .bind(before.bundle_id)
    .bind(repo.repo_id)
    .bind(&selection.path)
    .bind(&source.digest)
    .fetch_optional(&state.db)
    .await?;
    let dir = state.games_dir();
    let pending = if let Some(current) = current
        && tokio::fs::try_exists(dir.join(current.to_string()).join(&source.entry)).await?
    {
        None
    } else {
        Some(source.download(&api, &repo, &dir).await?)
    };

    // Never hold a row lock during a remote request. Recheck ownership and the active
    // version before switching, including the user's pause/rollback/draft decisions.
    let mut tx = state.db.begin().await?;
    let github_id = linked_owner(&mut tx, uid).await?;
    let binding = sqlx::query(
        "UPDATE github_org_repositories SET full_name=$4,default_branch=$5
        WHERE user_id=$1 AND github_id=$2 AND repo_id=$3",
    )
    .bind(uid)
    .bind(github_id)
    .bind(repo.repo_id)
    .bind(&repo.full_name)
    .bind(&repo.default_branch)
    .execute(&mut *tx)
    .await?;
    let game = owned_game(&mut tx, uid, id).await?;
    if binding.rows_affected() != 1
        || game.bundle_id != before.bundle_id
        || game.updated_at != before.updated_at
    {
        return Err(changed());
    }
    let mut queued = false;
    if let Some(bundle) = automatic {
        queued=sqlx::query_scalar("SELECT v.next_check<=now() FROM game_bundle_versions v JOIN games g ON g.bundle_id=v.bundle_id
           WHERE v.bundle_id=$1 AND v.auto_sync AND g.status='published' AND v.org_path=$2 AND v.org_repo_id=$3 FOR UPDATE OF v")
           .bind(bundle).bind(&selection.path).bind(repo.repo_id).fetch_optional(&mut *tx).await?.ok_or_else(changed)?;
    }
    let target = if let Some(temp) = pending {
        let bundle = Uuid::new_v4();
        sqlx::query("INSERT INTO game_bundle_versions
          (game_id,bundle_id,kind,entry_file,file_size_bytes,org_repo_id,org_path,org_commit,org_digest)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)")
          .bind(id).bind(bundle).bind(source.kind()).bind(&source.entry).bind(source.size as i64)
          .bind(repo.repo_id).bind(&selection.path).bind(&source.commit).bind(&source.digest)
          .execute(&mut *tx).await?;
        activate_version(&mut tx, id, bundle).await?;
        tokio::fs::rename(temp.path(), dir.join(bundle.to_string())).await?;
        bundle
    } else {
        if automatic.is_none() {
            sqlx::query(
                "UPDATE games SET status='published',updated_at=clock_timestamp() WHERE id=$1",
            )
            .bind(id)
            .execute(&mut *tx)
            .await?;
        }
        current.ok_or_else(changed)?
    };
    sqlx::query("UPDATE game_bundle_versions SET auto_sync=$2,org_commit=$3,checked_at=now(), sync_error=NULL,
          next_check=CASE WHEN $4 THEN now() ELSE now()+interval '30 minutes' END WHERE bundle_id=$1")
        .bind(target).bind(selection.auto_sync).bind(&source.commit).bind(queued).execute(&mut *tx).await?;
    tx.commit().await?;
    state.github_games.wake();
    Ok(())
}

fn verify_signature(key: &[u8], body: &[u8], signature: &str) -> bool {
    let Some(bytes) = signature
        .strip_prefix("sha256=")
        .and_then(|v| hex::decode(v).ok())
    else {
        return false;
    };
    let Ok(mut mac) = Hmac::<Sha256>::new_from_slice(key) else {
        return false;
    };
    mac.update(body);
    mac.verify_slice(&bytes).is_ok()
}

#[derive(Deserialize)]
struct Push {
    #[serde(rename = "ref")]
    git_ref: String,
    repository: PushRepo,
}
#[derive(Deserialize)]
struct PushRepo {
    id: i64,
    default_branch: String,
}

#[handler]
pub(super) async fn webhook(
    Data(state): Data<&AppState>,
    req: &Request,
    body: Vec<u8>,
) -> AppResult<StatusCode> {
    let secret = state
        .github_games
        .org
        .secret()
        .ok_or_else(|| AppError::not_found("Webhook 未启用"))?;
    let header = |name: &str| {
        req.headers()
            .get(name)
            .and_then(|s| s.to_str().ok())
            .unwrap_or("")
    };
    if !verify_signature(secret, &body, header("x-hub-signature-256")) {
        return Err(AppError::forbidden("Webhook 签名不匹配"));
    }
    if header("x-github-event") == "push" {
        let push: Push =
            serde_json::from_slice(&body).map_err(|_| AppError::bad_request("无效的推送事件"))?;
        if push.git_ref == format!("refs/heads/{}", push.repository.default_branch) {
            sqlx::query("UPDATE game_bundle_versions SET next_check=now() WHERE org_repo_id=$1 AND auto_sync")
                .bind(push.repository.id).execute(&state.db).await?;
        }
    }
    Ok(StatusCode::ACCEPTED)
}

async fn process_one(state: &AppState) -> AppResult<bool> {
    // Durable queue: identical pushes coalesce. The next scheduled check also
    // recovers missed webhooks and jobs interrupted by a process restart.
    let job=sqlx::query_as::<_,(Uuid,Uuid,Uuid,String)>(
        "WITH due AS (SELECT v.bundle_id, g.author_id FROM game_bundle_versions v
           JOIN games g ON g.bundle_id=v.bundle_id
           JOIN github_org_repositories r ON r.user_id=g.author_id AND r.repo_id=v.org_repo_id
           WHERE v.auto_sync AND v.next_check<=now() AND g.status='published'
           ORDER BY v.next_check LIMIT 1 FOR UPDATE OF v SKIP LOCKED)
         UPDATE game_bundle_versions v SET next_check=now()+interval '30 minutes'
         FROM due WHERE v.bundle_id=due.bundle_id RETURNING v.bundle_id,v.game_id,due.author_id,v.org_path")
        .fetch_optional(&state.db).await?;
    let Some((bundle, id, uid, path)) = job else {
        return Ok(false);
    };
    if let Err(err) = synchronize(
        state,
        uid,
        id,
        Selection {
            path,
            auto_sync: true,
        },
        Some(bundle),
    )
    .await
    {
        tracing::warn!(%id,%err,"automatic repository sync failed");
        sqlx::query("UPDATE game_bundle_versions SET sync_error=$2,checked_at=now(),
            next_check=LEAST(next_check,now()+interval '5 minutes') WHERE bundle_id=$1 AND auto_sync")
            .bind(bundle).bind(err.to_string()).execute(&state.db).await?;
    }
    Ok(true)
}

pub(crate) async fn worker(state: AppState) {
    loop {
        let delay = match process_one(&state).await {
            Ok(true) => 1,
            Ok(false) => 5,
            Err(e) => {
                tracing::warn!(%e,"repository sync queue unavailable");
                30
            }
        };
        tokio::time::sleep(Duration::from_secs(delay)).await;
    }
}

#[cfg(test)]
mod integration;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn webhook_signature_is_bound_to_raw_payload() {
        let mut mac = Hmac::<Sha256>::new_from_slice(b"test").unwrap();
        mac.update(b"original");
        let signature = format!("sha256={}", hex::encode(mac.finalize().into_bytes()));
        assert!(verify_signature(b"test", b"original", &signature));
        assert!(!verify_signature(b"test", b"changed", &signature));
        assert!(!verify_signature(b"test", b"original", ""));
    }
}
