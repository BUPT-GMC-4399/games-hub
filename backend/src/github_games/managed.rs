use super::{GithubRepo, Organization, organization::Error};
use crate::{auth::require_user, error::AppResult, state::AppState};
use poem::{
    handler,
    web::{Data, Json, cookie::CookieJar},
};
use serde::Serialize;
use sqlx::{FromRow, PgPool};
use std::time::Duration;
use uuid::Uuid;

#[cfg(test)]
mod tests;

#[derive(FromRow)]
struct Assignment {
    user_id: Uuid,
    maintainer_id: i64,
    repo_id: Option<i64>,
    org_id: Option<i64>,
    full_name: String,
    phase: String,
    invitation_id: Option<i64>,
    access_source: Option<String>,
    username: String,
    github_id: Option<i64>,
}

impl Assignment {
    fn matches_name(&self, org: &Organization) -> bool {
        self.full_name
            .eq_ignore_ascii_case(&format!("{}/{}", org.name, self.username))
    }

    fn managed_access(&self) -> bool {
        self.invitation_id.is_some()
            || matches!(self.access_source.as_deref(), Some("granting" | "managed"))
    }

    async fn revoke(&self, org: &Organization, name: &str, login: &str) -> Result<(), Error> {
        let mut invitation = self.invitation_id;
        if self.access_source.as_deref() == Some("granting") {
            // A lost PUT response can mean either a pending invitation or direct access.
            invitation = org
                .pending_invitation(name, None, self.maintainer_id)
                .await?;
            if invitation.is_none() && !org.has_access(name, login, self.maintainer_id).await? {
                return Ok(());
            }
        }
        org.revoke(name, login, invitation).await
    }

    async fn replace_missing(&self, org: &Organization) -> Result<Outcome, Error> {
        if !self.matches_name(org) {
            return Err(Error::Conflict);
        }
        let repo = org.create(&self.username).await?;
        if Some(repo.owner.id) != self.org_id || Some(repo.id) == self.repo_id {
            return Err(Error::Conflict);
        }
        Ok(Outcome::Created(repo))
    }

    // A rename must not block revocation. A transfer must block every write.
    async fn owned_repository(&self, org: &Organization) -> Result<GithubRepo, Error> {
        let repo = org.repository(self.repo_id.ok_or(Error::Missing)?).await?;
        if Some(repo.owner.id) != self.org_id
            || repo.owner.kind != "Organization"
            || !repo
                .full_name
                .split_once('/')
                .is_some_and(|(owner, _)| owner.eq_ignore_ascii_case(&org.name))
        {
            return Err(Error::Conflict);
        }
        Ok(repo)
    }

    async fn remote(&self, org: &Organization) -> Result<GithubRepo, Error> {
        let repo = self.owned_repository(org).await?;
        if !self.matches_name(org)
            || repo.visibility != "private"
            || !repo.full_name.eq_ignore_ascii_case(&self.full_name)
        {
            return Err(Error::Conflict);
        }
        Ok(repo)
    }
}

#[derive(Serialize)]
pub(crate) struct RepositoryStatus {
    status: &'static str,
    full_name: Option<String>,
    available: bool,
}

impl RepositoryStatus {
    fn new(status: &'static str, full_name: Option<String>) -> Self {
        Self {
            status,
            full_name,
            available: status == "ready",
        }
    }
}

async fn lookup(db: &PgPool, user_id: Uuid) -> AppResult<Option<Assignment>> {
    Ok(sqlx::query_as(
        "SELECT r.*, u.username, u.github_id FROM github_game_repositories r
         JOIN users u ON u.id = r.user_id WHERE r.user_id = $1",
    )
    .bind(user_id)
    .fetch_optional(db)
    .await?)
}

async fn status(state: &AppState, user_id: Uuid, linked: bool) -> AppResult<RepositoryStatus> {
    if !linked {
        return Ok(RepositoryStatus::new("unlinked", None));
    }
    let Some(org) = &state.github_games.organization else {
        return Ok(RepositoryStatus::new("disabled", None));
    };
    let Some(row) = lookup(&state.db, user_id).await? else {
        let creator: bool =
            sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM games WHERE author_id=$1)")
                .bind(user_id)
                .fetch_one(&state.db)
                .await?;
        return Ok(RepositoryStatus::new(
            if creator { "pending" } else { "ineligible" },
            None,
        ));
    };
    if !row.matches_name(org) {
        return Ok(RepositoryStatus::new("conflict", None));
    }
    if row.github_id != Some(row.maintainer_id) {
        return Ok(RepositoryStatus::new("pending", None));
    }
    let phase = match row.phase.as_str() {
        "ready" => "ready",
        "invited" => "invited",
        "expired" => "expired",
        "restricted" => return Ok(RepositoryStatus::new("restricted", None)),
        "failed" => return Ok(RepositoryStatus::new("failed", None)),
        "conflict" => return Ok(RepositoryStatus::new("conflict", None)),
        _ => return Ok(RepositoryStatus::new("pending", None)),
    };
    Ok(RepositoryStatus::new(
        phase,
        row.repo_id.map(|_| row.full_name),
    ))
}

pub(crate) fn repository_endpoint() -> impl poem::Endpoint<Output = poem::Response> {
    poem::get(get_repository)
}

#[handler]
async fn get_repository(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
) -> AppResult<Json<RepositoryStatus>> {
    let user = require_user(state, jar).await?;
    Ok(Json(
        status(state, user.id, user.github_login.is_some()).await?,
    ))
}

// The repository credential publishes server-owned builds independently of
// whether the uploader has accepted a collaborator invitation.
pub(super) async fn destination(
    db: &PgPool,
    org: &Organization,
    author: Uuid,
    id: i64,
) -> Result<(), Error> {
    let row = lookup(db, author)
        .await
        .map_err(|_| Error::Failed)?
        .filter(|r| {
            r.github_id == Some(r.maintainer_id)
                && r.repo_id == Some(id)
                && !matches!(r.phase.as_str(), "detached" | "revoking" | "conflict")
        })
        .ok_or(Error::Conflict)?;
    row.remote(org).await.map(|_| ())
}

// The database is the durable queue. A scan also picks up existing authors,
// uploads from other processes and accounts linked after their first draft.
async fn enqueue(db: &PgPool, org: &Organization) -> AppResult<()> {
    sqlx::query(
        "INSERT INTO github_game_repositories (user_id, maintainer_id, full_name)
         SELECT u.id, u.github_id, $1 || '/' || u.username FROM users u
         WHERE u.github_id IS NOT NULL AND EXISTS (SELECT 1 FROM games WHERE author_id=u.id)
           AND NOT EXISTS (SELECT 1 FROM github_game_repositories r WHERE r.user_id=u.id)
         ON CONFLICT DO NOTHING",
    )
    .bind(&org.name)
    .execute(db)
    .await?;
    sqlx::query(
        "UPDATE github_game_repositories r
         SET phase='pending', maintainer_id=u.github_id, next_attempt_at=NOW(), checked_at=NULL
         FROM users u WHERE u.id=r.user_id AND r.phase='detached' AND u.github_id IS NOT NULL
           AND EXISTS (SELECT 1 FROM games WHERE author_id=u.id)",
    )
    .execute(db)
    .await?;
    Ok(())
}

enum Outcome {
    Created(GithubRepo),
    Granting,
    Invited(i64),
    Expired,
    Restricted,
    Ready { managed: bool },
    Detached,
}

async fn reconcile(row: &Assignment, org: &Organization) -> Result<Outcome, Error> {
    if row.phase == "revoking" || row.github_id != Some(row.maintainer_id) {
        if row.managed_access() {
            let repo = match row.owned_repository(org).await {
                // On relink, only a newly created ID in the same organization
                // can replace an inaccessible repository. Never reuse the old ID.
                Err(Error::Missing) if row.github_id.is_some() => {
                    return row.replace_missing(org).await;
                }
                result => result?,
            };
            let (_, name) = repo.full_name.split_once('/').ok_or(Error::Conflict)?;
            let login = org.login(row.maintainer_id).await?;
            row.revoke(org, name, &login).await?;
        }
        return Ok(Outcome::Detached);
    }
    if !row.matches_name(org) {
        return Err(Error::Conflict);
    }
    if row.repo_id.is_none() {
        return org.create(&row.username).await.map(Outcome::Created);
    }
    match row.remote(org).await {
        Ok(_) => {}
        // A deletion leaves a stale ID. Only a successful create can replace it.
        // An occupied name (including an inaccessible repo) is never adopted.
        Err(Error::Missing) => return row.replace_missing(org).await,
        Err(err) => return Err(err),
    }
    // Resolve the current handle from the OAuth ID, never trust a stale login.
    let login = org.login(row.maintainer_id).await?;
    if !org.is_member(&login, row.maintainer_id).await? {
        if row.managed_access() {
            row.revoke(org, &row.username, &login).await?;
        }
        return Ok(Outcome::Restricted);
    }
    if org
        .has_access(&row.username, &login, row.maintainer_id)
        .await?
    {
        return Ok(Outcome::Ready {
            managed: row.managed_access(),
        });
    }
    // An administrator may have deliberately removed or downgraded the role.
    if matches!(row.access_source.as_deref(), Some("managed" | "existing")) {
        return Err(Error::Conflict);
    }
    if let Some(id) = org
        .pending_invitation(&row.username, row.invitation_id, row.maintainer_id)
        .await?
    {
        return if row.managed_access() {
            Ok(Outcome::Invited(id))
        } else {
            Err(Error::Conflict)
        };
    }
    if row.invitation_id.is_some() {
        return Ok(Outcome::Expired);
    }
    if row.access_source.is_none() {
        // Commit ownership of the upcoming grant before the remote side effect.
        return Ok(Outcome::Granting);
    }
    match org.grant(&row.username, &login, row.maintainer_id).await? {
        Some(id) => Ok(Outcome::Invited(id)),
        None => Ok(Outcome::Ready { managed: true }),
    }
}

async fn process_one(db: &PgPool, org: &Organization) -> AppResult<bool> {
    let mut tx = db.begin().await?;
    // Skip other workers' claims. OAuth unlink takes this same row lock, so
    // revocation can never be overwritten by a concurrent grant response.
    let row: Option<Assignment> = sqlx::query_as(
        "SELECT r.*, u.username, u.github_id FROM github_game_repositories r
         JOIN users u ON u.id=r.user_id
         WHERE r.phase <> 'detached' AND r.next_attempt_at <= NOW()
         ORDER BY (r.phase='revoking') DESC, r.next_attempt_at
         LIMIT 1 FOR UPDATE OF r SKIP LOCKED",
    )
    .fetch_optional(&mut *tx)
    .await?;
    let Some(row) = row else {
        tx.rollback().await?;
        return Ok(false);
    };

    let mut repo_id = row.repo_id;
    let mut org_id = row.org_id;
    let mut invitation = row.invitation_id;
    let mut access_source = row.access_source.as_deref();
    let (phase, retry_seconds): (&str, i32) = match reconcile(&row, org).await {
        Ok(Outcome::Created(repo)) => {
            // Persist GitHub IDs before inviting, even if the grant later fails.
            repo_id = Some(repo.id);
            org_id = Some(repo.owner.id);
            invitation = None;
            access_source = None;
            if row.phase == "revoking" || row.github_id != Some(row.maintainer_id) {
                ("detached", 0)
            } else {
                ("pending", 0)
            }
        }
        Ok(Outcome::Granting) => {
            access_source = Some("granting");
            ("pending", 0)
        }
        Ok(Outcome::Ready { managed }) => {
            invitation = None;
            access_source = Some(if managed { "managed" } else { "existing" });
            ("ready", 3600)
        }
        Ok(Outcome::Invited(id)) => {
            invitation = Some(id);
            access_source = None;
            ("invited", 300)
        }
        Ok(Outcome::Expired) => {
            invitation = None;
            ("expired", 86_400)
        }
        Ok(Outcome::Restricted) => {
            invitation = None;
            access_source = None;
            ("restricted", 3600)
        }
        Ok(Outcome::Detached) => {
            invitation = None;
            access_source = None;
            ("detached", 0)
        }
        Err(err) => {
            tracing::warn!(event="creator_repository_sync_failed", phase=%row.phase, repo_id=?row.repo_id, reason=?err);
            if row.phase == "revoking" || row.github_id != Some(row.maintainer_id) {
                ("revoking", 900)
            } else if err == Error::Conflict {
                ("conflict", 3600)
            } else {
                ("failed", 300)
            }
        }
    };
    sqlx::query(
        "UPDATE github_game_repositories SET phase=$2, repo_id=$3, org_id=$4,
         invitation_id=$5, checked_at=NOW(), next_attempt_at=NOW()+$6::integer*INTERVAL '1 second',
         access_source=$7 WHERE user_id=$1",
    )
    .bind(row.user_id)
    .bind(phase)
    .bind(repo_id)
    .bind(org_id)
    .bind(invitation)
    .bind(retry_seconds)
    .bind(access_source)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(true)
}

pub(crate) async fn manage_repositories(state: AppState) {
    let Some(org) = &state.github_games.organization else {
        return;
    };
    loop {
        let result: AppResult<()> = async {
            enqueue(&state.db, org).await?;
            while process_one(&state.db, org).await? {
                state.github_games.releases.notify_one();
            }
            Ok(())
        }
        .await;
        if let Err(err) = result {
            tracing::warn!(event="creator_repository_worker_failed", %err);
        }
        tokio::select! {
            _ = state.github_games.work.notified() => {},
            _ = tokio::time::sleep(Duration::from_secs(60)) => {},
        }
    }
}
