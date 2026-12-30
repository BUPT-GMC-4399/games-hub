use crate::desktop_auth::{Codes, Start};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::{DateTime, Utc};
use poem::{
    Request, Response, handler,
    http::{StatusCode, header},
    web::{
        Data, Json, Path as PathParam, Query,
        cookie::{Cookie, CookieJar, SameSite},
    },
};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::FromRow;
use std::sync::Arc;
use url::Url;
use uuid::Uuid;

use crate::{
    auth::{
        USER_PUBLIC_COLS, UserPublic, create_session, lock_admin_roles, new_session, require_admin,
        require_user, session_hash, should_bootstrap_admin, verify_current_password,
    },
    error::{AppError, AppResult},
    state::AppState,
};

const OAUTH_STATE_COOKIE: &str = "gh_oauth_state";
const OAUTH_STATE_TTL_SECS: u64 = 600;

#[derive(Debug, Clone, FromRow)]
struct SiteSettingsRow {
    github_oauth_enabled: bool,
    github_allow_registration: bool,
    github_client_id: String,
    github_client_secret: String,
    github_callback_url: String,
    github_allowed_org: String,
    github_private_space_org: String,
    updated_at: DateTime<Utc>,
}

#[derive(Debug, Serialize)]
pub struct PublicAuthConfig {
    pub github_enabled: bool,
    pub desktop_github_enabled: bool,
    pub github_allow_registration: bool,
    pub github_allowed_org: String,
    pub github_private_space_org: String,
}

#[derive(Debug, Serialize)]
pub struct AdminSettingsResp {
    pub github_oauth_enabled: bool,
    pub github_allow_registration: bool,
    pub github_client_id: String,
    pub has_github_client_secret: bool,
    pub github_client_secret_hint: String,
    pub github_callback_url: String,
    pub github_allowed_org: String,
    pub github_private_space_org: String,
    pub suggested_callback_url: String,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateAdminSettingsReq {
    pub github_oauth_enabled: bool,
    pub github_allow_registration: bool,
    pub github_client_id: String,
    pub github_client_secret: Option<String>,
    pub clear_github_client_secret: Option<bool>,
    pub github_callback_url: String,
    pub github_allowed_org: String,
    #[serde(default)]
    pub github_private_space_org: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateUserAdminReq {
    pub is_admin: bool,
}

#[derive(Debug, Deserialize)]
pub struct GithubCallbackQuery {
    pub code: Option<String>,
    pub state: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GithubTokenResp {
    access_token: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GithubUserResp {
    id: i64,
    login: String,
    name: Option<String>,
    bio: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GithubOrgResp {
    login: String,
}

struct GithubIdentity {
    user: GithubUserResp,
    org_member: bool,
    org_name: String,
}

async fn load_settings(state: &AppState) -> AppResult<SiteSettingsRow> {
    let row = sqlx::query_as::<_, SiteSettingsRow>(
        "SELECT github_oauth_enabled, github_allow_registration, github_client_id,
                github_client_secret, github_callback_url, github_allowed_org,
                github_private_space_org, updated_at
         FROM site_settings WHERE id = 1",
    )
    .fetch_one(&state.db)
    .await?;
    Ok(row)
}

fn mask_secret(secret: &str) -> String {
    let len = secret.len();
    if len == 0 {
        return String::new();
    }
    if len <= 6 {
        return "••••••".to_owned();
    }
    format!("{}••••{}", &secret[..3], &secret[len - 3..])
}

fn derive_callback_url(req: &Request) -> String {
    let proto = req
        .headers()
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok())
        .filter(|s| matches!(*s, "http" | "https"))
        .unwrap_or("https");
    let host = req
        .headers()
        .get("x-forwarded-host")
        .or_else(|| req.headers().get(header::HOST))
        .and_then(|v| v.to_str().ok())
        .unwrap_or("localhost:8080");
    format!("{proto}://{host}/api/auth/github/callback")
}

fn redirect_with_query(path: &str, key: &str, value: &str) -> Response {
    let mut url = Url::parse("http://local.invalid").expect("static base url");
    url.set_path(path);
    url.query_pairs_mut().append_pair(key, value);
    let location = match url.query() {
        Some(q) => format!("{}?{q}", url.path()),
        None => url.path().to_owned(),
    };
    Response::builder()
        .status(StatusCode::FOUND)
        .header(header::LOCATION, location)
        .header(header::REFERRER_POLICY, "no-referrer")
        .finish()
}

fn redirect_to(location: &str) -> Response {
    Response::builder()
        .status(StatusCode::FOUND)
        .header(header::LOCATION, location)
        .header(header::REFERRER_POLICY, "no-referrer")
        .finish()
}

pub fn sanitize_github_username(login: &str) -> String {
    let mut out = String::new();
    for ch in login.chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' {
            out.push(ch.to_ascii_lowercase());
        }
        if out.len() >= 20 {
            break;
        }
    }
    let trimmed = out.trim_matches('-').to_owned();
    if trimmed.len() >= 3 {
        trimmed
    } else if trimmed.is_empty() {
        "gh_user".to_owned()
    } else {
        format!("gh_{trimmed}")
    }
}

async fn allocate_unique_username(state: &AppState, base: &str) -> AppResult<String> {
    let exists: bool =
        sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM users WHERE username = $1)")
            .bind(base)
            .fetch_one(&state.db)
            .await?;
    if !exists {
        return Ok(base.to_owned());
    }
    let prefix = &base[..base.len().min(17)];
    for _ in 0..8 {
        let suffix = &Uuid::new_v4().simple().to_string()[..5];
        let candidate = format!("{prefix}_{suffix}");
        let taken: bool =
            sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM users WHERE username = $1)")
                .bind(&candidate)
                .fetch_one(&state.db)
                .await?;
        if !taken {
            return Ok(candidate);
        }
    }
    Ok(format!("gh_{}", &Uuid::new_v4().simple().to_string()[..10]))
}

#[handler]
pub async fn public_auth_config(Data(state): Data<&AppState>) -> AppResult<Json<PublicAuthConfig>> {
    let s = load_settings(state).await?;
    let ready = settings_ready(&s);
    Ok(Json(PublicAuthConfig {
        github_enabled: ready,
        desktop_github_enabled: ready,
        github_allow_registration: s.github_allow_registration,
        github_allowed_org: s.github_allowed_org,
        github_private_space_org: s.github_private_space_org,
    }))
}

#[handler]
pub async fn get_admin_settings(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    req: &Request,
) -> AppResult<Json<AdminSettingsResp>> {
    require_admin(state, jar).await?;
    let s = load_settings(state).await?;
    Ok(Json(AdminSettingsResp {
        github_oauth_enabled: s.github_oauth_enabled,
        github_allow_registration: s.github_allow_registration,
        github_client_id: s.github_client_id,
        has_github_client_secret: !s.github_client_secret.is_empty(),
        github_client_secret_hint: mask_secret(&s.github_client_secret),
        github_callback_url: s.github_callback_url,
        github_allowed_org: s.github_allowed_org,
        github_private_space_org: s.github_private_space_org,
        suggested_callback_url: derive_callback_url(req),
        updated_at: s.updated_at,
    }))
}

#[handler]
pub async fn update_admin_settings(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    req_http: &Request,
    Json(req): Json<UpdateAdminSettingsReq>,
) -> AppResult<Json<AdminSettingsResp>> {
    require_admin(state, jar).await?;
    let current = load_settings(state).await?;

    let client_id = req.github_client_id.trim().to_owned();
    let callback_url = req.github_callback_url.trim().to_owned();
    let allowed_org = req.github_allowed_org.trim().to_owned();
    let private_space_org = req
        .github_private_space_org
        .as_deref()
        .map(str::trim)
        .unwrap_or(&current.github_private_space_org)
        .to_owned();

    if !callback_url.is_empty() {
        let parsed = Url::parse(&callback_url)
            .map_err(|_| AppError::bad_request("回调地址格式不正确，请输入完整 http(s):// URL"))?;
        if !matches!(parsed.scheme(), "http" | "https") {
            return Err(AppError::bad_request(
                "回调地址必须以 http:// 或 https:// 开头",
            ));
        }
    }

    for org in [&allowed_org, &private_space_org] {
        if !org.is_empty()
            && !org
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        {
            return Err(AppError::bad_request(
                "GitHub 组织名称只能包含字母、数字、- 和 _",
            ));
        }
    }

    let client_secret = if req.clear_github_client_secret == Some(true) {
        String::new()
    } else if let Some(ref incoming) = req.github_client_secret {
        let trimmed = incoming.trim();
        if trimmed.is_empty() {
            current.github_client_secret
        } else {
            trimmed.to_owned()
        }
    } else {
        current.github_client_secret
    };

    if req.github_oauth_enabled && (client_id.is_empty() || client_secret.is_empty()) {
        return Err(AppError::bad_request(
            "开启 GitHub 登录前，请先填写 Client ID 和 Client Secret",
        ));
    }

    let updated = sqlx::query_as::<_, SiteSettingsRow>(
        "UPDATE site_settings
         SET github_oauth_enabled = $1,
             github_allow_registration = $2,
             github_client_id = $3,
             github_client_secret = $4,
             github_callback_url = $5,
             github_allowed_org = $6,
             github_private_space_org = $7,
             updated_at = NOW()
         WHERE id = 1
         RETURNING github_oauth_enabled, github_allow_registration, github_client_id,
                   github_client_secret, github_callback_url, github_allowed_org,
                   github_private_space_org, updated_at",
    )
    .bind(req.github_oauth_enabled)
    .bind(req.github_allow_registration)
    .bind(&client_id)
    .bind(&client_secret)
    .bind(&callback_url)
    .bind(&allowed_org)
    .bind(&private_space_org)
    .fetch_one(&state.db)
    .await?;

    Ok(Json(AdminSettingsResp {
        github_oauth_enabled: updated.github_oauth_enabled,
        github_allow_registration: updated.github_allow_registration,
        github_client_id: updated.github_client_id,
        has_github_client_secret: !updated.github_client_secret.is_empty(),
        github_client_secret_hint: mask_secret(&updated.github_client_secret),
        github_callback_url: updated.github_callback_url,
        github_allowed_org: updated.github_allowed_org,
        github_private_space_org: updated.github_private_space_org,
        suggested_callback_url: derive_callback_url(req_http),
        updated_at: updated.updated_at,
    }))
}

#[handler]
pub async fn list_admin_users(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
) -> AppResult<Json<Vec<UserPublic>>> {
    require_admin(state, jar).await?;
    let sql = format!(
        "SELECT {USER_PUBLIC_COLS}
         FROM users
         ORDER BY is_admin DESC, created_at ASC, id"
    );
    let rows = sqlx::query_as::<_, UserPublic>(&sql)
        .fetch_all(&state.db)
        .await?;
    Ok(Json(rows))
}

#[handler]
pub async fn update_user_role(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    PathParam(target_id): PathParam<Uuid>,
    Json(req): Json<UpdateUserAdminReq>,
) -> AppResult<Json<UserPublic>> {
    let admin = require_admin(state, jar).await?;
    let mut tx = state.db.begin().await?;
    // Serialize role updates so concurrent demotions cannot remove every administrator.
    lock_admin_roles(&mut tx).await?;
    let still_admin: bool = sqlx::query_scalar("SELECT is_admin FROM users WHERE id = $1")
        .bind(admin.id)
        .fetch_one(&mut *tx)
        .await?;
    if !still_admin {
        return Err(AppError::forbidden("admin permission required"));
    }

    if !req.is_admin && target_id == admin.id {
        let has_other_admin: bool =
            sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM users WHERE is_admin AND id <> $1)")
                .bind(target_id)
                .fetch_one(&mut *tx)
                .await?;
        if !has_other_admin {
            return Err(AppError::bad_request("系统至少需要保留一位管理员"));
        }
    }

    let update_role_sql = format!(
        "UPDATE users SET is_admin = $1 WHERE id = $2
         RETURNING {USER_PUBLIC_COLS}"
    );
    let updated = sqlx::query_as::<_, UserPublic>(&update_role_sql)
        .bind(req.is_admin)
        .bind(target_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| AppError::not_found("user not found"))?;
    tx.commit().await?;
    tracing::info!(event = "user_role_updated", is_admin = updated.is_admin);
    Ok(Json(updated))
}

#[derive(Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "snake_case")]
enum GithubFlow {
    #[default]
    Login,
    #[serde(skip)]
    Desktop,
    Link,
    Password,
    RefreshOrg,
}

impl GithubFlow {
    fn name(self) -> &'static str {
        match self {
            Self::Login => "login",
            Self::Desktop => "desktop",
            Self::Link => "link",
            Self::Password => "password",
            Self::RefreshOrg => "refresh_org",
        }
    }

    fn return_path(self) -> &'static str {
        match self {
            Self::Login | Self::Desktop => "/",
            Self::Link | Self::Password | Self::RefreshOrg => "/settings",
        }
    }
}

#[derive(Deserialize)]
pub struct GithubStartQuery {
    #[serde(default)]
    mode: GithubFlow,
}

fn settings_ready(settings: &SiteSettingsRow) -> bool {
    settings.github_oauth_enabled
        && !settings.github_client_id.trim().is_empty()
        && !settings.github_client_secret.trim().is_empty()
}

fn callback_url(settings: &SiteSettingsRow, req: &Request) -> String {
    if settings.github_callback_url.trim().is_empty() {
        derive_callback_url(req)
    } else {
        settings.github_callback_url.trim().to_owned()
    }
}

#[handler]
pub async fn desktop_start(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    req: &Request,
    Query(start): Query<Start>,
) -> AppResult<Response> {
    start.validate()?;
    let settings = load_settings(state).await?;
    if !settings_ready(&settings) {
        return Ok(start.failed("unavailable"));
    }
    let authorize = github_authorization(
        state,
        jar,
        req,
        &settings,
        GithubFlow::Desktop,
        &start.pack(),
    );
    let mut response = redirect_to(authorize.as_str());
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    Ok(response)
}

#[handler]
pub async fn github_start(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    req: &Request,
    Query(query): Query<GithubStartQuery>,
) -> AppResult<Response> {
    let flow = query.mode;
    let settings = load_settings(state).await?;
    if !settings_ready(&settings) {
        return Ok(redirect_with_query(
            flow.return_path(),
            "auth_error",
            "管理员尚未配置 GitHub 登录",
        ));
    }
    let initiating_session = match flow {
        GithubFlow::Login => String::new(),
        GithubFlow::Desktop => return Err(AppError::bad_request("请使用桌面登录入口")),
        GithubFlow::Link => {
            return Err(AppError::bad_request("请在个人配置中确认密码后绑定 GitHub"));
        }
        GithubFlow::Password | GithubFlow::RefreshOrg => {
            let user = require_user(state, jar).await?;
            if user.github_login.is_none() {
                return Err(AppError::bad_request("请先绑定 GitHub"));
            }
            session_hash(jar)?
        }
    };
    Ok(redirect_to(
        github_authorization(state, jar, req, &settings, flow, &initiating_session).as_str(),
    ))
}

#[derive(Deserialize)]
pub struct ConfirmPasswordReq {
    password: String,
}

#[derive(Serialize)]
pub struct GithubLinkResp {
    url: String,
}

async fn confirm_password(state: &AppState, user_id: Uuid, password: String) -> AppResult<String> {
    let hash: Option<String> = sqlx::query_scalar("SELECT password_hash FROM users WHERE id = $1")
        .bind(user_id)
        .fetch_one(&state.db)
        .await?;
    let hash = hash.ok_or_else(|| AppError::bad_request("请先设置站内密码"))?;
    verify_current_password(password, &hash).await?;
    Ok(hash)
}

#[handler]
pub async fn github_link(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    req: &Request,
    Json(body): Json<ConfirmPasswordReq>,
) -> AppResult<Json<GithubLinkResp>> {
    let user = require_user(state, jar).await?;
    if user.github_login.is_some() {
        return Err(AppError::conflict("当前账号已绑定 GitHub"));
    }
    let settings = load_settings(state).await?;
    if !settings_ready(&settings) {
        return Err(AppError::bad_request("管理员尚未配置 GitHub 登录"));
    }
    confirm_password(state, user.id, body.password).await?;
    let url = github_authorization(
        state,
        jar,
        req,
        &settings,
        GithubFlow::Link,
        &session_hash(jar)?,
    );
    Ok(Json(GithubLinkResp { url: url.into() }))
}

fn github_authorization(
    state: &AppState,
    jar: &CookieJar,
    req: &Request,
    settings: &SiteSettingsRow,
    flow: GithubFlow,
    initiating_session: &str,
) -> Url {
    let mut raw_state = [0u8; 16];
    let mut raw_verifier = [0u8; 32];
    let mut rng = rand::thread_rng();
    rng.fill_bytes(&mut raw_state);
    rng.fill_bytes(&mut raw_verifier);
    let oauth_state = hex::encode(raw_state);
    let verifier = URL_SAFE_NO_PAD.encode(raw_verifier);
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let mut cookie = Cookie::new_with_str(
        OAUTH_STATE_COOKIE,
        format!(
            "{oauth_state}:{verifier}:{}:{initiating_session}",
            flow.name()
        ),
    );
    cookie.set_http_only(true);
    cookie.set_same_site(SameSite::Lax);
    cookie.set_path("/api");
    cookie.set_max_age(std::time::Duration::from_secs(OAUTH_STATE_TTL_SECS));
    cookie.set_secure(state.cfg.cookie_secure);
    jar.add(cookie);

    let scope = if settings.github_allowed_org.trim().is_empty()
        && settings.github_private_space_org.trim().is_empty()
    {
        "read:user"
    } else {
        "read:user read:org"
    };
    let mut authorize = Url::parse("https://github.com/login/oauth/authorize")
        .expect("static github authorize url");
    authorize
        .query_pairs_mut()
        .append_pair("client_id", settings.github_client_id.trim())
        .append_pair("redirect_uri", &callback_url(settings, req))
        .append_pair("scope", scope)
        .append_pair("state", &oauth_state)
        .append_pair("code_challenge", &challenge)
        .append_pair("code_challenge_method", "S256");
    authorize
}

#[handler]
pub async fn github_callback(
    Data(state): Data<&AppState>,
    Data(codes): Data<&Arc<Codes>>,
    jar: &CookieJar,
    req: &Request,
    Query(query): Query<GithubCallbackQuery>,
) -> Response {
    let cookie = jar.get(OAUTH_STATE_COOKIE);
    let mut cleared = Cookie::new_with_str(OAUTH_STATE_COOKIE, "");
    cleared.set_http_only(true);
    cleared.set_same_site(SameSite::Lax);
    cleared.set_path("/api");
    cleared.set_max_age(std::time::Duration::from_secs(0));
    cleared.set_secure(state.cfg.cookie_secure);
    jar.add(cleared);

    let mut values = cookie
        .as_ref()
        .map(|c| c.value_str())
        .unwrap_or("")
        .split(':');
    let expected_state = values.next().filter(|s| !s.is_empty());
    let verifier = values.next();
    let flow = match values.next() {
        Some("desktop") => GithubFlow::Desktop,
        Some("link") => GithubFlow::Link,
        Some("password") => GithubFlow::Password,
        Some("refresh_org") => GithubFlow::RefreshOrg,
        _ => GithubFlow::Login,
    };
    let session = values.next().filter(|s| !s.is_empty());
    let desktop = if matches!(flow, GithubFlow::Desktop) {
        let Some(start) = session.and_then(Start::unpack) else {
            return redirect_with_query("/", "auth_error", "桌面登录参数已过期，请重试");
        };
        if expected_state.is_none() || expected_state != query.state.as_deref() {
            return redirect_with_query("/", "auth_error", "GitHub 授权校验失败，请重试");
        }
        Some(start)
    } else {
        None
    };
    let failure = |err: &str| match &desktop {
        Some(start) => start.failed(if query.error.is_some() {
            "access_denied"
        } else {
            "authorization_failed"
        }),
        None => redirect_with_query(flow.return_path(), "auth_error", err),
    };
    if query.error.is_some() {
        return failure("GitHub 授权取消或失败");
    }
    let (Some(code), Some(got_state), Some(want_state), Some(verifier)) =
        (query.code, query.state, expected_state, verifier)
    else {
        return failure("GitHub 授权状态已过期，请重试");
    };
    if got_state != want_state || code.is_empty() {
        return failure("GitHub 授权校验失败，请重试");
    }

    let result: AppResult<Response> = async {
        let current = match flow {
            GithubFlow::Login | GithubFlow::Desktop => None,
            GithubFlow::Link | GithubFlow::Password | GithubFlow::RefreshOrg => {
                let current_hash = session_hash(jar)?;
                if session != Some(current_hash.as_str()) {
                    return Err(AppError::forbidden("登录会话已变更，请重新开始 GitHub 授权"));
                }
                Some((require_user(state, jar).await?, current_hash))
            }
        };
        let settings = load_settings(state).await?;
        if !settings_ready(&settings) {
            return Err(AppError::bad_request("GitHub 登录当前未启用"));
        }
        let identity =
            github_identity(state, &settings, &callback_url(&settings, req), &code, verifier).await?;
        let gh_user = &identity.user;
        match (flow, current) {
            (GithubFlow::Link, Some((user, token_hash))) => {
                let linked = sqlx::query(
                    "UPDATE users
                     SET github_id = $1, github_login = $2,
                         github_org_member = $3, github_org_name = $4, github_org_checked_at = NOW()
                     WHERE id = $5 AND github_id IS NULL AND EXISTS (
                       SELECT 1 FROM sessions WHERE token_hash = $6 AND user_id = $5 AND expires_at > NOW()
                     )",
                )
                .bind(gh_user.id)
                .bind(&gh_user.login)
                .bind(identity.org_member)
                .bind(&identity.org_name)
                .bind(user.id)
                .bind(token_hash)
                .execute(&state.db)
                .await
                .map_err(|err| match err {
                    sqlx::Error::Database(ref db) if db.is_unique_violation() =>
                        AppError::conflict("该 GitHub 账号已绑定到其他用户"),
                    _ => err.into(),
                })?;
                if linked.rows_affected() == 0 {
                    return Err(AppError::conflict("账号状态已变更，请重新打开个人配置"));
                }
                tracing::info!(event = "github_linked", org_member = identity.org_member);
                state.github_games.wake();
                let msg = if identity.org_member && !identity.org_name.is_empty() {
                    format!("GitHub 已绑定，已验证 {} 组织成员身份并解锁里空间", identity.org_name)
                } else {
                    "GitHub 已绑定".to_owned()
                };
                Ok(redirect_with_query("/settings", "auth_ok", &msg))
            }
            (GithubFlow::RefreshOrg, Some((user, token_hash))) => {
                let refreshed = sqlx::query(
                    "UPDATE users
                     SET github_login = $1,
                         github_org_member = $2, github_org_name = $3, github_org_checked_at = NOW()
                     WHERE id = $4 AND github_id = $5 AND EXISTS (
                       SELECT 1 FROM sessions WHERE token_hash = $6 AND user_id = $4 AND expires_at > NOW()
                     )",
                )
                .bind(&gh_user.login)
                .bind(identity.org_member)
                .bind(&identity.org_name)
                .bind(user.id)
                .bind(gh_user.id)
                .bind(token_hash)
                .execute(&state.db)
                .await?;
                if refreshed.rows_affected() == 0 {
                    return Err(AppError::forbidden("请使用当前账号已绑定的 GitHub 完成验证"));
                }
                tracing::info!(event = "github_org_refreshed", org_member = identity.org_member);
                let msg = if identity.org_member && !identity.org_name.is_empty() {
                    format!("已验证 {} 组织成员身份，里空间已解锁", identity.org_name)
                } else if !identity.org_name.is_empty() {
                    format!("已刷新状态：当前 GitHub 账号不在 {} 组织中", identity.org_name)
                } else {
                    "已刷新 GitHub 状态".to_owned()
                };
                Ok(redirect_with_query("/settings", "auth_ok", &msg))
            }
            (GithubFlow::Password, Some((user, token_hash))) => {
                let verified = sqlx::query(
                    "UPDATE sessions s SET github_password_verified_id = $1,
                                           github_password_verified_until = NOW() + INTERVAL '10 minutes'
                     FROM users u
                     WHERE s.user_id = u.id AND u.id = $2 AND u.github_id = $1
                       AND s.token_hash = $3 AND s.expires_at > NOW()",
                )
                .bind(gh_user.id)
                .bind(user.id)
                .bind(token_hash)
                .execute(&state.db)
                .await?;
                if verified.rows_affected() == 0 {
                    return Err(AppError::forbidden("请使用当前账号已绑定的 GitHub 完成验证"));
                }
                let _ = sqlx::query(
                    "UPDATE users SET github_org_member = $1, github_org_name = $2, github_org_checked_at = NOW()
                     WHERE id = $3 AND github_id = $4",
                )
                .bind(identity.org_member)
                .bind(&identity.org_name)
                .bind(user.id)
                .bind(gh_user.id)
                .execute(&state.db)
                .await;
                tracing::info!(event = "github_password_verified");
                Ok(redirect_with_query("/settings", "auth_ok", "GitHub 验证成功，请设置新密码"))
            }
            (GithubFlow::Login | GithubFlow::Desktop, None) => {
                let handoff = desktop.as_ref().map(|start| (codes.as_ref(), start));
                github_login(state, jar, settings, identity, handoff).await
            },
            _ => Err(AppError::forbidden("GitHub 授权状态已变更")),
        }
    }.await;
    match result {
        Ok(response) => response,
        Err(err) => {
            tracing::warn!(event = "github_oauth_failed", flow = flow.name());
            failure(&err.to_string())
        }
    }
}

async fn github_identity(
    state: &AppState,
    settings: &SiteSettingsRow,
    callback_url: &str,
    code: &str,
    verifier: &str,
) -> AppResult<GithubIdentity> {
    let token_resp = state
        .http
        .post("https://github.com/login/oauth/access_token")
        .header(header::ACCEPT.as_str(), "application/json")
        .form(&[
            ("client_id", settings.github_client_id.trim()),
            ("client_secret", settings.github_client_secret.trim()),
            ("code", code.trim()),
            ("redirect_uri", callback_url),
            ("code_verifier", verifier),
        ])
        .send()
        .await
        .map_err(|e| {
            tracing::error!("github token exchange failed: {e}");
            AppError::bad_request("无法连接 GitHub 令牌服务")
        })?
        .json::<GithubTokenResp>()
        .await
        .map_err(|e| {
            tracing::error!("github token parse failed: {e}");
            AppError::bad_request("解析 GitHub 令牌响应失败")
        })?;

    let Some(access_token) = token_resp.access_token.filter(|t| !t.is_empty()) else {
        return Err(AppError::bad_request("GitHub 授权失败，请重试"));
    };

    let gh_user = state
        .http
        .get("https://api.github.com/user")
        .header(header::USER_AGENT.as_str(), "games-hub")
        .header(header::ACCEPT.as_str(), "application/vnd.github+json")
        .bearer_auth(&access_token)
        .send()
        .await
        .map_err(|e| {
            tracing::error!("github user fetch failed: {e}");
            AppError::bad_request("无法读取 GitHub 用户信息")
        })?
        .error_for_status()
        .map_err(|_| AppError::bad_request("GitHub 用户信息请求被拒绝"))?
        .json::<GithubUserResp>()
        .await
        .map_err(|e| {
            tracing::error!("github user parse failed: {e}");
            AppError::bad_request("解析 GitHub 用户信息失败")
        })?;

    let allowed_org = settings.github_allowed_org.trim();
    let private_space_org = settings.github_private_space_org.trim();
    let mut org_member = false;
    if !allowed_org.is_empty() || !private_space_org.is_empty() {
        let orgs = state
            .http
            .get("https://api.github.com/user/orgs?per_page=100")
            .header(header::USER_AGENT.as_str(), "games-hub")
            .header(header::ACCEPT.as_str(), "application/vnd.github+json")
            .bearer_auth(&access_token)
            .send()
            .await
            .map_err(|e| {
                tracing::error!("github orgs fetch failed: {e}");
                AppError::bad_request("无法校验 GitHub 组织成员身份")
            })?
            .error_for_status()
            .map_err(|_| AppError::bad_request("读取 GitHub 组织列表被拒绝"))?
            .json::<Vec<GithubOrgResp>>()
            .await
            .map_err(|_| AppError::bad_request("解析 GitHub 组织列表失败"))?;

        if !allowed_org.is_empty()
            && !orgs
                .iter()
                .any(|o| o.login.eq_ignore_ascii_case(allowed_org))
        {
            return Err(AppError::forbidden(format!(
                "当前站点仅允许 GitHub 组织 {allowed_org} 的成员登录"
            )));
        }

        if !private_space_org.is_empty() {
            org_member = orgs
                .iter()
                .any(|o| o.login.eq_ignore_ascii_case(private_space_org));
        }
    }
    Ok(GithubIdentity {
        user: gh_user,
        org_member,
        org_name: private_space_org.to_owned(),
    })
}

async fn github_login(
    state: &AppState,
    jar: &CookieJar,
    settings: SiteSettingsRow,
    identity: GithubIdentity,
    desktop: Option<(&Codes, &Start)>,
) -> AppResult<Response> {
    let gh_user = identity.user;
    if let Some(user_id) = sqlx::query_scalar::<_, Uuid>(
        "UPDATE users
         SET github_login = $1, github_org_member = $2, github_org_name = $3, github_org_checked_at = NOW()
         WHERE github_id = $4
         RETURNING id",
    )
    .bind(&gh_user.login)
    .bind(identity.org_member)
    .bind(&identity.org_name)
    .bind(gh_user.id)
    .fetch_optional(&state.db)
    .await?
    {
        if let Some((codes, start)) = desktop {
            return codes.issue(start, user_id, gh_user.id);
        }
        create_session(state, jar, user_id).await?;
        return Ok(redirect_to("/"));
    }

    // Quick registration via GitHub
    if !settings.github_allow_registration {
        if let Some((_, start)) = desktop {
            return Ok(start.failed("registration_disabled"));
        }
        return Ok(redirect_with_query(
            "/",
            "auth_error",
            "管理员已关闭 GitHub 自动注册，请先登录已有账号后再绑定 GitHub",
        ));
    }

    let base_username = sanitize_github_username(&gh_user.login);
    let username = allocate_unique_username(state, &base_username).await?;
    let display_name: String = gh_user
        .name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&gh_user.login)
        .chars()
        .take(40)
        .collect();
    let bio: String = gh_user
        .bio
        .as_deref()
        .map(str::trim)
        .unwrap_or("")
        .chars()
        .take(280)
        .collect();
    let user_id = Uuid::new_v4();
    let avatar_hue = (rand::random::<u16>() % 360) as i16;
    let mut tx = state.db.begin().await?;
    let is_admin = should_bootstrap_admin(&mut tx).await?;

    sqlx::query(
        "INSERT INTO users (id, username, display_name, bio, avatar_hue, is_admin, github_id, github_login, github_org_member, github_org_name, github_org_checked_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW())",
    )
    .bind(user_id)
    .bind(&username)
    .bind(&display_name)
    .bind(&bio)
    .bind(avatar_hue)
    .bind(is_admin)
    .bind(gh_user.id)
    .bind(&gh_user.login)
    .bind(identity.org_member)
    .bind(&identity.org_name)
    .execute(&mut *tx)
    .await?;

    if let Some((codes, start)) = desktop {
        tx.commit().await?;
        return codes.issue(start, user_id, gh_user.id);
    }
    let cookie = new_session(state, &mut *tx, user_id).await?;
    tx.commit().await?;
    jar.add(cookie);
    Ok(redirect_to("/"))
}

#[handler]
pub async fn unlink_github(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    Json(req): Json<ConfirmPasswordReq>,
) -> AppResult<Json<UserPublic>> {
    let user = require_user(state, jar).await?;
    let token_hash = session_hash(jar)?;
    let hash = confirm_password(state, user.id, req.password).await?;

    let mut tx = state.db.begin().await?;
    let unlink_sql = format!(
        "UPDATE users
         SET github_id = NULL, github_login = NULL,
             github_org_member = FALSE, github_org_name = '', github_org_checked_at = NULL
         WHERE id = $1 AND password_hash = $2 AND EXISTS (
           SELECT 1 FROM sessions WHERE token_hash = $3 AND user_id = $1 AND expires_at > NOW()
         )
         RETURNING {USER_PUBLIC_COLS}"
    );
    let updated = sqlx::query_as::<_, UserPublic>(&unlink_sql)
        .bind(user.id)
        .bind(hash)
        .bind(token_hash)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| AppError::conflict("账号状态已变更，请重试"))?;
    crate::github_games::detach_repository(&mut tx, user.id).await?;
    crate::github_games::org::detach(&mut tx, user.id).await?;
    sqlx::query(
        "UPDATE sessions SET github_password_verified_id = NULL, github_password_verified_until = NULL
         WHERE user_id = $1 AND github_password_verified_id IS NOT NULL",
    )
    .bind(user.id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    state.github_games.wake();
    tracing::info!(event = "github_unlinked");
    Ok(Json(updated))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitizes_github_logins() {
        assert_eq!(sanitize_github_username("Luty4ng"), "luty4ng");
        assert_eq!(sanitize_github_username("-ab-"), "gh_ab");
        assert_eq!(sanitize_github_username("a"), "gh_a");
        assert_eq!(
            sanitize_github_username("Very-Long-GitHub-Username-12345"),
            "very-long-github-use"
        );
    }

    #[test]
    fn masks_secrets_safely() {
        assert_eq!(mask_secret(""), "");
        assert_eq!(mask_secret("1234"), "••••••");
        assert_eq!(mask_secret("abcdef123456xyz"), "abc••••xyz");
    }
}
