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
use sqlx::FromRow;
use url::Url;
use uuid::Uuid;

use crate::{
    auth::{
        UserPublic, create_session, current_user_opt, hash_password, require_admin, require_user,
        should_bootstrap_admin,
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
    updated_at: DateTime<Utc>,
}

#[derive(Debug, Serialize)]
pub struct PublicAuthConfig {
    pub github_enabled: bool,
    pub github_allow_registration: bool,
    pub github_allowed_org: String,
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
    pub error_description: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GithubTokenResp {
    access_token: Option<String>,
    error: Option<String>,
    error_description: Option<String>,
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

async fn load_settings(state: &AppState) -> AppResult<SiteSettingsRow> {
    let row = sqlx::query_as::<_, SiteSettingsRow>(
        "SELECT github_oauth_enabled, github_allow_registration, github_client_id,
                github_client_secret, github_callback_url, github_allowed_org, updated_at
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
        .finish()
}

fn redirect_to(location: &str) -> Response {
    Response::builder()
        .status(StatusCode::FOUND)
        .header(header::LOCATION, location)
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
    let ready = s.github_oauth_enabled
        && !s.github_client_id.trim().is_empty()
        && !s.github_client_secret.trim().is_empty();
    Ok(Json(PublicAuthConfig {
        github_enabled: ready,
        github_allow_registration: s.github_allow_registration,
        github_allowed_org: s.github_allowed_org,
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

    if !callback_url.is_empty() {
        let parsed = Url::parse(&callback_url)
            .map_err(|_| AppError::bad_request("回调地址格式不正确，请输入完整 http(s):// URL"))?;
        if !matches!(parsed.scheme(), "http" | "https") {
            return Err(AppError::bad_request(
                "回调地址必须以 http:// 或 https:// 开头",
            ));
        }
    }

    if !allowed_org.is_empty()
        && !allowed_org
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err(AppError::bad_request(
            "GitHub 组织名称只能包含字母、数字、- 和 _",
        ));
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
             updated_at = NOW()
         WHERE id = 1
         RETURNING github_oauth_enabled, github_allow_registration, github_client_id,
                   github_client_secret, github_callback_url, github_allowed_org, updated_at",
    )
    .bind(req.github_oauth_enabled)
    .bind(req.github_allow_registration)
    .bind(&client_id)
    .bind(&client_secret)
    .bind(&callback_url)
    .bind(&allowed_org)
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
    let rows = sqlx::query_as::<_, UserPublic>(
        "SELECT id, username, display_name, bio, avatar_hue, is_admin, github_login, created_at
         FROM users
         ORDER BY is_admin DESC, created_at ASC
         LIMIT 200",
    )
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
    require_admin(state, jar).await?;

    if !req.is_admin {
        let other_admins: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM users WHERE is_admin = TRUE AND id <> $1")
                .bind(target_id)
                .fetch_one(&state.db)
                .await?;
        if other_admins == 0 {
            return Err(AppError::bad_request("系统至少需要保留一位管理员"));
        }
    }

    let updated = sqlx::query_as::<_, UserPublic>(
        "UPDATE users SET is_admin = $1 WHERE id = $2
         RETURNING id, username, display_name, bio, avatar_hue, is_admin, github_login, created_at",
    )
    .bind(req.is_admin)
    .bind(target_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::not_found("user not found"))?;

    Ok(Json(updated))
}

#[handler]
pub async fn github_start(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    req: &Request,
) -> AppResult<Response> {
    let settings = load_settings(state).await?;
    if !settings.github_oauth_enabled
        || settings.github_client_id.trim().is_empty()
        || settings.github_client_secret.trim().is_empty()
    {
        return Ok(redirect_with_query(
            "/",
            "auth_error",
            "管理员尚未开启或未配置 GitHub 快速登录",
        ));
    }

    let mut raw = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut raw);
    let oauth_state = hex::encode(raw);

    let mut cookie = Cookie::new_with_str(OAUTH_STATE_COOKIE, oauth_state.clone());
    cookie.set_http_only(true);
    cookie.set_same_site(SameSite::Lax);
    cookie.set_path("/api");
    cookie.set_max_age(std::time::Duration::from_secs(OAUTH_STATE_TTL_SECS));
    if state.cfg.cookie_secure {
        cookie.set_secure(true);
    }
    jar.add(cookie);

    let callback_url = if settings.github_callback_url.trim().is_empty() {
        derive_callback_url(req)
    } else {
        settings.github_callback_url.trim().to_owned()
    };

    let scope = if settings.github_allowed_org.trim().is_empty() {
        "read:user"
    } else {
        "read:user read:org"
    };

    let mut authorize = Url::parse("https://github.com/login/oauth/authorize")
        .expect("static github authorize url");
    authorize
        .query_pairs_mut()
        .append_pair("client_id", settings.github_client_id.trim())
        .append_pair("redirect_uri", &callback_url)
        .append_pair("scope", scope)
        .append_pair("state", &oauth_state);

    Ok(redirect_to(authorize.as_str()))
}

#[handler]
pub async fn github_callback(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    req: &Request,
    Query(query): Query<GithubCallbackQuery>,
) -> AppResult<Response> {
    let clear_state = || {
        let mut cleared = Cookie::new_with_str(OAUTH_STATE_COOKIE, "");
        cleared.set_http_only(true);
        cleared.set_same_site(SameSite::Lax);
        cleared.set_path("/api");
        cleared.set_max_age(std::time::Duration::from_secs(0));
        jar.add(cleared);
    };

    if let Some(err) = query.error {
        clear_state();
        let msg = query.error_description.unwrap_or(err);
        return Ok(redirect_with_query(
            "/",
            "auth_error",
            &format!("GitHub 授权取消或失败：{msg}"),
        ));
    }

    let expected_state = jar
        .get(OAUTH_STATE_COOKIE)
        .map(|c| c.value_str().to_owned());
    clear_state();

    let (Some(code), Some(got_state), Some(want_state)) = (query.code, query.state, expected_state)
    else {
        return Ok(redirect_with_query(
            "/",
            "auth_error",
            "GitHub 授权状态已过期，请重试",
        ));
    };
    if got_state != want_state || code.trim().is_empty() {
        return Ok(redirect_with_query(
            "/",
            "auth_error",
            "GitHub 授权校验失败，请重试",
        ));
    }

    let settings = load_settings(state).await?;
    if !settings.github_oauth_enabled
        || settings.github_client_id.trim().is_empty()
        || settings.github_client_secret.trim().is_empty()
    {
        return Ok(redirect_with_query(
            "/",
            "auth_error",
            "GitHub 登录当前未启用",
        ));
    }

    let callback_url = if settings.github_callback_url.trim().is_empty() {
        derive_callback_url(req)
    } else {
        settings.github_callback_url.trim().to_owned()
    };

    let token_resp = state
        .http
        .post("https://github.com/login/oauth/access_token")
        .header(header::ACCEPT.as_str(), "application/json")
        .form(&[
            ("client_id", settings.github_client_id.trim()),
            ("client_secret", settings.github_client_secret.trim()),
            ("code", code.trim()),
            ("redirect_uri", callback_url.as_str()),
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
        let msg = token_resp
            .error_description
            .or(token_resp.error)
            .unwrap_or_else(|| "Client ID / Secret 配置可能有误".to_owned());
        return Ok(redirect_with_query(
            "/",
            "auth_error",
            &format!("GitHub 登录失败：{msg}"),
        ));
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
    if !allowed_org.is_empty() {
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

        let is_member = orgs
            .iter()
            .any(|o| o.login.eq_ignore_ascii_case(allowed_org));
        if !is_member {
            return Ok(redirect_with_query(
                "/",
                "auth_error",
                &format!("当前站点仅允许 GitHub 组织 {allowed_org} 的成员登录"),
            ));
        }
    }

    // Bind GitHub to currently signed-in account
    if let Some(current) = current_user_opt(state, jar).await? {
        let owner_of_gh: Option<Uuid> =
            sqlx::query_scalar("SELECT id FROM users WHERE github_id = $1")
                .bind(gh_user.id)
                .fetch_optional(&state.db)
                .await?;
        if let Some(other_id) = owner_of_gh
            && other_id != current.id
        {
            return Ok(redirect_with_query(
                &format!("/u/{}", current.username),
                "auth_error",
                "该 GitHub 账号已绑定到其他用户",
            ));
        }
        sqlx::query("UPDATE users SET github_id = $1, github_login = $2 WHERE id = $3")
            .bind(gh_user.id)
            .bind(&gh_user.login)
            .bind(current.id)
            .execute(&state.db)
            .await?;
        return Ok(redirect_with_query(
            &format!("/u/{}", current.username),
            "auth_ok",
            &format!("已绑定 GitHub 账号 @{}", gh_user.login),
        ));
    }

    // Existing GitHub-bound account -> sign in
    if let Some(existing_id) =
        sqlx::query_scalar::<_, Uuid>("SELECT id FROM users WHERE github_id = $1")
            .bind(gh_user.id)
            .fetch_optional(&state.db)
            .await?
    {
        sqlx::query("UPDATE users SET github_login = $1 WHERE id = $2")
            .bind(&gh_user.login)
            .bind(existing_id)
            .execute(&state.db)
            .await?;
        create_session(state, jar, existing_id).await?;
        return Ok(redirect_to("/"));
    }

    // Quick registration via GitHub
    if !settings.github_allow_registration {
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
    let pw_hash = hash_password(Uuid::new_v4().to_string()).await?;
    let user_id = Uuid::new_v4();
    let avatar_hue = (rand::random::<u16>() % 360) as i16;
    let is_admin = should_bootstrap_admin(state).await?;

    sqlx::query(
        "INSERT INTO users (id, username, display_name, password_hash, bio, avatar_hue, is_admin, github_id, github_login)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
    )
    .bind(user_id)
    .bind(&username)
    .bind(&display_name)
    .bind(&pw_hash)
    .bind(&bio)
    .bind(avatar_hue)
    .bind(is_admin)
    .bind(gh_user.id)
    .bind(&gh_user.login)
    .execute(&state.db)
    .await?;

    create_session(state, jar, user_id).await?;
    Ok(redirect_to("/"))
}

#[handler]
pub async fn unlink_github(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
) -> AppResult<Json<UserPublic>> {
    let user = require_user(state, jar).await?;
    let updated = sqlx::query_as::<_, UserPublic>(
        "UPDATE users SET github_id = NULL, github_login = NULL WHERE id = $1
         RETURNING id, username, display_name, bio, avatar_hue, is_admin, github_login, created_at",
    )
    .bind(user.id)
    .fetch_one(&state.db)
    .await?;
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
