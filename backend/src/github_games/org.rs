//! Public repositories owned by the configured organization, one per creator.
mod client;
mod files;
mod sync;

use chrono::{DateTime, Utc};
use poem::{
    EndpointExt, Route, get, handler,
    http::StatusCode,
    middleware::SizeLimit,
    post,
    web::{Data, Json, Path, cookie::CookieJar},
};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{FromRow, PgConnection};
use uuid::Uuid;

use super::{BindRepository, GithubAccount, linked_owner, repo_name, valid_repo_component};
use crate::{
    auth::{require_admin, require_user},
    error::{AppError, AppResult},
    state::AppState,
};
pub(crate) use client::Client;
use client::{Api, send};
pub(crate) use sync::worker;

pub(crate) fn routes(app: Route) -> Route {
    app.at(
        "/api/github/org-repository",
        post(create_repository).delete(unbind),
    )
    .at(
        "/api/admin/users/:id/org-repository",
        get(admin_binding)
            .put(assign.with(SizeLimit::new(2048)))
            .delete(admin_unbind),
    )
    .at("/api/github/org-repository/entries", get(entries))
    .at(
        "/api/my-games/:id/org-source",
        get(source)
            .post(sync::publish.with(SizeLimit::new(4096)))
            .patch(sync::toggle.with(SizeLimit::new(1024))),
    )
    .at(
        "/api/github/org-webhook",
        post(sync::webhook.with(SizeLimit::new(4 * 1024 * 1024))),
    )
}

#[derive(Debug, Serialize, FromRow)]
struct Binding {
    #[serde(skip)]
    repo_id: i64,
    full_name: String,
    default_branch: String,
}

#[derive(Deserialize)]
struct Remote {
    id: i64,
    full_name: String,
    default_branch: String,
    owner: GithubAccount,
    visibility: String,
    archived: bool,
    disabled: bool,
}

impl Remote {
    fn checked(self, org: &str) -> AppResult<Binding> {
        if self.owner.kind != "Organization"
            || self.visibility != "public"
            || self.archived
            || self.disabled
            || !repo_name(&self.full_name).is_some_and(|(owner, _)| owner.eq_ignore_ascii_case(org))
        {
            return Err(AppError::forbidden(format!(
                "只能使用 {org} 组织下可用的公开仓库"
            )));
        }
        Ok(Binding {
            repo_id: self.id,
            full_name: self.full_name,
            default_branch: self.default_branch,
        })
    }
}

async fn binding(state: &AppState, uid: Uuid) -> AppResult<Option<Binding>> {
    Ok(sqlx::query_as(
        "SELECT r.repo_id,r.full_name,r.default_branch FROM github_org_repositories r
        JOIN users u ON r.user_id=u.id AND r.github_id=u.github_id WHERE r.user_id=$1",
    )
    .bind(uid)
    .fetch_optional(&state.db)
    .await?)
}

async fn remote(state: &AppState, uid: Uuid) -> AppResult<(Api, Binding)> {
    let bound = binding(state, uid)
        .await?
        .ok_or_else(|| AppError::conflict("请先关联组织仓库"))?;
    let config = &state.github_games.org;
    let api = config.api(&state.github_games.client).await?;
    let repo = api
        .get::<Remote>(&["repositories", &bound.repo_id.to_string()])
        .await?
        .checked(&config.organization)?;
    if repo.repo_id != bound.repo_id {
        return Err(AppError::conflict("仓库身份已改变"));
    }
    Ok((api, repo))
}

#[derive(Serialize, FromRow)]
struct Source {
    org_path: String,
    org_commit: String,
    auto_sync: bool,
    checked_at: Option<DateTime<Utc>>,
    sync_error: Option<String>,
}

#[derive(Serialize)]
struct Status {
    organization: String,
    can_create: bool,
    repository: Option<Binding>,
    source: Option<Source>,
}

#[handler]
async fn source(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Status>> {
    let user = require_user(state, jar).await?;
    let game = super::owned_game(&mut *state.db.acquire().await?, user.id, id).await?;
    let repository = binding(state, user.id).await?;
    let source = sqlx::query_as(
        "SELECT org_path,org_commit,auto_sync,checked_at,sync_error
        FROM game_bundle_versions WHERE bundle_id=$1 AND org_repo_id=$2",
    )
    .bind(game.bundle_id)
    .bind(repository.as_ref().map(|r| r.repo_id))
    .fetch_optional(&state.db)
    .await?;
    let org = &state.github_games.org;
    Ok(Json(Status {
        organization: org.organization.clone(),
        can_create: org.secret().is_some(),
        repository,
        source,
    }))
}

#[handler]
async fn entries(Data(state): Data<&AppState>, jar: &CookieJar) -> AppResult<Json<Vec<String>>> {
    let user = require_user(state, jar).await?;
    let (api, repo) = remote(state, user.id).await?;
    let (_, tree) = api.tree(&repo).await?;
    Ok(Json(
        tree.entries().into_iter().map(str::to_owned).collect(),
    ))
}

async fn bind(state: &AppState, uid: Uuid, github_id: i64, repo: &Binding) -> AppResult<()> {
    let mut tx = state.db.begin().await?;
    if linked_owner(&mut tx, uid).await? != github_id {
        return Err(AppError::conflict("GitHub 账号已改变"));
    }
    let inserted = sqlx::query(
        "INSERT INTO github_org_repositories(user_id,github_id,repo_id,full_name,default_branch)
        VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING",
    )
    .bind(uid)
    .bind(github_id)
    .bind(repo.repo_id)
    .bind(&repo.full_name)
    .bind(&repo.default_branch)
    .execute(&mut *tx)
    .await?;
    if inserted.rows_affected() == 0 {
        return Err(AppError::conflict("此用户或仓库已有关联，请先解除原关联"));
    }
    tx.commit().await?;
    Ok(())
}

#[handler]
async fn admin_binding(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    Path(uid): Path<Uuid>,
) -> AppResult<Json<Option<Binding>>> {
    require_admin(state, jar).await?;
    Ok(Json(binding(state, uid).await?))
}

#[handler]
async fn assign(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    Path(uid): Path<Uuid>,
    Json(req): Json<BindRepository>,
) -> AppResult<Json<Binding>> {
    require_admin(state, jar).await?;
    let github_id = linked_owner(&mut *state.db.acquire().await?, uid).await?;
    let config = &state.github_games.org;
    let (org, name) = repo_name(&req.repository)
        .filter(|(o, _)| o.eq_ignore_ascii_case(&config.organization))
        .ok_or_else(|| AppError::bad_request(format!("请输入 {}/仓库名", config.organization)))?;
    let api = config.api(&state.github_games.client).await?;
    let repo = api
        .get::<Remote>(&["repos", org, name])
        .await?
        .checked(&config.organization)?;
    bind(state, uid, github_id, &repo).await?;
    Ok(Json(repo))
}

#[handler]
async fn create_repository(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    req: &poem::Request,
) -> AppResult<Json<Binding>> {
    if req
        .headers()
        .get("x-games-hub-repository")
        .is_none_or(|value| value != "1")
    {
        return Err(AppError::forbidden("请从作品管理页创建仓库"));
    }
    let user = require_user(state, jar).await?;
    let github_id = linked_owner(&mut *state.db.acquire().await?, user.id).await?;
    if binding(state, user.id).await?.is_some() {
        return Err(AppError::conflict("已有组织仓库"));
    }
    let config = &state.github_games.org;
    if config.secret().is_none() {
        return Err(AppError::conflict("管理员尚未配置 GitHub App"));
    }
    let api = config.api(&state.github_games.client).await?;
    let login = user
        .github_login
        .filter(|v| valid_repo_component(v, 39))
        .ok_or_else(|| AppError::forbidden("请重新绑定 GitHub"))?;
    let account: GithubAccount = api.get(&["users", &login]).await?;
    if account.id != github_id || account.kind != "User" {
        return Err(AppError::conflict("请重新使用 GitHub 登录以刷新账号"));
    }
    let org = &config.organization;
    let name = format!("games-{github_id}");
    let request = api
        .request(Method::POST, &["orgs", org, "repos"])
        .json(&json!({
            "name":name,
            "private":false,
            "auto_init":true,
            "description":format!("Games Hub · @{login}")
        }));
    let repo = send(request)
        .await?
        .json::<Remote>()
        .await
        .map_err(|_| super::github_unavailable())?
        .checked(org)?;
    // An existing repository is never claimed or granted access based on its name.
    if !repo
        .full_name
        .eq_ignore_ascii_case(&format!("{org}/{name}"))
    {
        return Err(AppError::conflict("GitHub 返回的仓库名称不匹配"));
    }
    let grant = send(
        api.request(Method::PUT, &["repos", org, &name, "collaborators", &login])
            .json(&json!({"permission":"push"})),
    )
    .await;
    bind(state, user.id, github_id, &repo).await?;
    if grant.is_err() {
        return Err(AppError::conflict(
            "仓库已创建并关联，写入邀请失败，请联系管理员补充权限",
        ));
    }
    Ok(Json(repo))
}

pub(crate) async fn detach(conn: &mut PgConnection, uid: Uuid) -> AppResult<()> {
    let repo = sqlx::query_scalar::<_, i64>(
        "DELETE FROM github_org_repositories WHERE user_id=$1 RETURNING repo_id",
    )
    .bind(uid)
    .fetch_optional(&mut *conn)
    .await?;
    if let Some(repo) = repo {
        sqlx::query("UPDATE games g SET status='draft', updated_at=clock_timestamp()
            FROM game_bundle_versions v WHERE v.bundle_id=g.bundle_id AND g.author_id=$1 AND v.org_repo_id=$2")
            .bind(uid).bind(repo).execute(&mut *conn).await?;
        sqlx::query(
            "UPDATE game_bundle_versions SET auto_sync=false WHERE org_repo_id=$1 AND auto_sync",
        )
        .bind(repo)
        .execute(conn)
        .await?;
    }
    Ok(())
}

async fn unbind_user(state: &AppState, uid: Uuid) -> AppResult<StatusCode> {
    let mut tx = state.db.begin().await?;
    linked_owner(&mut tx, uid).await?;
    detach(&mut tx, uid).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[handler]
async fn unbind(Data(state): Data<&AppState>, jar: &CookieJar) -> AppResult<StatusCode> {
    let user = require_user(state, jar).await?;
    unbind_user(state, user.id).await
}

#[handler]
async fn admin_unbind(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    Path(uid): Path<Uuid>,
) -> AppResult<StatusCode> {
    require_admin(state, jar).await?;
    unbind_user(state, uid).await
}
