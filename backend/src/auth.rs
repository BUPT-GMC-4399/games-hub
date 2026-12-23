use argon2::{
    Argon2,
    password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString, rand_core::OsRng},
};
use chrono::{DateTime, Duration, Utc};
use poem::{
    handler,
    http::StatusCode,
    web::{
        Data, Json,
        cookie::{Cookie, CookieJar, SameSite},
    },
};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::{FromRow, PgExecutor, Postgres, Transaction};
use uuid::Uuid;

use crate::{
    error::{AppError, AppResult},
    state::AppState,
};

const SESSION_COOKIE: &str = "gh_session";
const SESSION_TTL_DAYS: i64 = 30;

pub(crate) const USER_PUBLIC_COLS: &str = "id, username, display_name, bio, avatar_hue, avatar_version, is_admin, github_login, github_org_checked_at, (github_id IS NOT NULL AND github_org_member AND EXISTS (SELECT 1 FROM site_settings ss WHERE ss.id = 1 AND btrim(ss.github_private_space_org) <> '' AND lower(github_org_name) = lower(btrim(ss.github_private_space_org)))) AS can_access_private_space, created_at";

pub(crate) const USER_PUBLIC_COLS_U: &str = "u.id, u.username, u.display_name, u.bio, u.avatar_hue, u.avatar_version, u.is_admin, u.github_login, u.github_org_checked_at, (u.github_id IS NOT NULL AND u.github_org_member AND EXISTS (SELECT 1 FROM site_settings ss WHERE ss.id = 1 AND btrim(ss.github_private_space_org) <> '' AND lower(u.github_org_name) = lower(btrim(ss.github_private_space_org)))) AS can_access_private_space, u.created_at";

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct UserPublic {
    pub id: Uuid,
    pub username: String,
    pub display_name: String,
    pub bio: String,
    pub avatar_hue: i16,
    pub avatar_version: Option<Uuid>,
    pub is_admin: bool,
    pub github_login: Option<String>,
    pub github_org_checked_at: Option<DateTime<Utc>>,
    pub can_access_private_space: bool,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
pub struct RegisterReq {
    pub username: String,
    pub display_name: Option<String>,
    pub password: String,
}

#[derive(Debug, Deserialize)]
pub struct LoginReq {
    pub username: String,
    pub password: String,
}

#[derive(Debug, Deserialize)]
pub struct UpdateMeReq {
    pub display_name: Option<String>,
    pub bio: Option<String>,
    pub avatar_hue: Option<i16>,
}

#[derive(Debug, Serialize)]
pub struct MeResp {
    pub user: Option<UserPublic>,
}

pub fn normalize_username(raw: &str) -> AppResult<String> {
    let trimmed = raw.trim().to_ascii_lowercase();
    let valid_len = (3..=24).contains(&trimmed.len());
    let valid_chars = trimmed
        .bytes()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-');
    if !valid_len || !valid_chars || trimmed.starts_with('-') || trimmed.ends_with('-') {
        return Err(AppError::bad_request(
            "username must be 3-24 chars (a-z, 0-9, _, -)",
        ));
    }
    Ok(trimmed)
}

pub async fn hash_password(password: String) -> AppResult<String> {
    tokio::task::spawn_blocking(move || {
        let salt = SaltString::generate(&mut OsRng);
        Argon2::default()
            .hash_password(password.as_bytes(), &salt)
            .map(|h| h.to_string())
            .map_err(|e| AppError::internal(format!("hash password: {e}")))
    })
    .await
    .map_err(AppError::internal)?
}

async fn verify_password(password: String, hash: String) -> AppResult<bool> {
    tokio::task::spawn_blocking(move || {
        let parsed = PasswordHash::new(&hash)
            .map_err(|e| AppError::internal(format!("parse password hash: {e}")))?;
        Ok(Argon2::default()
            .verify_password(password.as_bytes(), &parsed)
            .is_ok())
    })
    .await
    .map_err(AppError::internal)?
}

pub(crate) fn hash_token(token: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(token.as_bytes());
    hex::encode(hasher.finalize())
}

pub(crate) async fn new_session<'e>(
    state: &AppState,
    db: impl PgExecutor<'e>,
    user_id: Uuid,
) -> AppResult<Cookie> {
    let mut raw = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut raw);
    let token = hex::encode(raw);
    let token_hash = hash_token(&token);
    let expires_at = Utc::now() + Duration::days(SESSION_TTL_DAYS);

    sqlx::query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)")
        .bind(&token_hash)
        .bind(user_id)
        .bind(expires_at)
        .execute(db)
        .await?;

    let mut cookie = Cookie::new_with_str(SESSION_COOKIE, token);
    cookie.set_http_only(true);
    cookie.set_same_site(SameSite::Lax);
    cookie.set_path("/api");
    cookie.set_max_age(std::time::Duration::from_secs(
        (SESSION_TTL_DAYS * 86400) as u64,
    ));
    if state.cfg.cookie_secure {
        cookie.set_secure(true);
    }
    Ok(cookie)
}

pub(crate) async fn create_session(
    state: &AppState,
    jar: &CookieJar,
    user_id: Uuid,
) -> AppResult<()> {
    jar.add(new_session(state, &state.db, user_id).await?);
    Ok(())
}

pub(crate) fn session_hash(jar: &CookieJar) -> AppResult<String> {
    jar.get(SESSION_COOKIE)
        .map(|cookie| hash_token(cookie.value_str()))
        .ok_or_else(|| AppError::unauthorized("请先登录"))
}

fn clear_session_cookie(state: &AppState, jar: &CookieJar) {
    let mut cookie = Cookie::new_with_str(SESSION_COOKIE, "");
    cookie.set_http_only(true);
    cookie.set_same_site(SameSite::Lax);
    cookie.set_path("/api");
    cookie.set_max_age(std::time::Duration::from_secs(0));
    cookie.set_secure(state.cfg.cookie_secure);
    jar.add(cookie);
}

/// First real registered user becomes admin automatically when no admin exists yet.
pub(crate) async fn should_bootstrap_admin(tx: &mut Transaction<'_, Postgres>) -> AppResult<bool> {
    lock_admin_roles(tx).await?;
    let has_admin: bool =
        sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM users WHERE is_admin = TRUE)")
            .fetch_one(&mut **tx)
            .await?;
    Ok(!has_admin)
}

pub(crate) async fn lock_admin_roles(tx: &mut Transaction<'_, Postgres>) -> AppResult<()> {
    sqlx::query("SELECT pg_advisory_xact_lock(319285104)")
        .execute(&mut **tx)
        .await?;
    Ok(())
}

pub async fn promote_env_admins(db: &sqlx::PgPool, raw_list: &str) -> anyhow::Result<()> {
    let names: Vec<String> = raw_list
        .split(',')
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
    if names.is_empty() {
        return Ok(());
    }
    let res = sqlx::query("UPDATE users SET is_admin = TRUE WHERE username = ANY($1)")
        .bind(&names)
        .execute(db)
        .await?;
    if res.rows_affected() > 0 {
        tracing::info!(
            "promoted {} admin user(s) from ADMIN_USERNAMES",
            res.rows_affected()
        );
    }
    Ok(())
}

pub async fn current_user_opt(state: &AppState, jar: &CookieJar) -> AppResult<Option<UserPublic>> {
    let Some(cookie) = jar.get(SESSION_COOKIE) else {
        return Ok(None);
    };
    let token_hash = hash_token(cookie.value_str());
    let sql = format!(
        "SELECT {USER_PUBLIC_COLS_U}
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = $1 AND s.expires_at > NOW()"
    );
    let user = sqlx::query_as::<_, UserPublic>(&sql)
        .bind(&token_hash)
        .fetch_optional(&state.db)
        .await?;
    Ok(user)
}

pub async fn require_user(state: &AppState, jar: &CookieJar) -> AppResult<UserPublic> {
    current_user_opt(state, jar)
        .await?
        .ok_or_else(|| AppError::unauthorized("please sign in first"))
}

pub async fn require_admin(state: &AppState, jar: &CookieJar) -> AppResult<UserPublic> {
    let user = require_user(state, jar).await?;
    if !user.is_admin {
        return Err(AppError::forbidden("admin permission required"));
    }
    Ok(user)
}

#[handler]
pub async fn register(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    Json(req): Json<RegisterReq>,
) -> AppResult<Json<MeResp>> {
    let username = normalize_username(&req.username)?;
    if req.password.len() < 6 || req.password.len() > 128 {
        return Err(AppError::bad_request("password must be 6-128 characters"));
    }
    let display_name = req
        .display_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&username);
    if display_name.chars().count() > 40 {
        return Err(AppError::bad_request("display name is too long (max 40)"));
    }

    let password_hash = hash_password(req.password).await?;
    let user_id = Uuid::new_v4();
    let avatar_hue = (rand::random::<u16>() % 360) as i16;
    let mut tx = state.db.begin().await?;
    let is_admin = should_bootstrap_admin(&mut tx).await?;

    let insert_sql = format!(
        "INSERT INTO users (id, username, display_name, password_hash, avatar_hue, is_admin)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING {USER_PUBLIC_COLS}"
    );
    let user = sqlx::query_as::<_, UserPublic>(&insert_sql)
        .bind(user_id)
        .bind(&username)
        .bind(display_name)
        .bind(&password_hash)
        .bind(avatar_hue)
        .bind(is_admin)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| match e {
            sqlx::Error::Database(ref db_err) if db_err.code().as_deref() == Some("23505") => {
                AppError::conflict("username is already taken")
            }
            other => AppError::from(other),
        })?;

    let cookie = new_session(state, &mut *tx, user.id).await?;
    tx.commit().await?;
    jar.add(cookie);
    Ok(Json(MeResp { user: Some(user) }))
}

#[handler]
pub async fn login(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    Json(req): Json<LoginReq>,
) -> AppResult<Json<MeResp>> {
    let username = req.username.trim().to_ascii_lowercase();
    if username.is_empty() || req.password.is_empty() {
        return Err(AppError::bad_request("username and password are required"));
    }

    #[derive(FromRow)]
    struct LoginRow {
        #[sqlx(flatten)]
        user: UserPublic,
        password_hash: Option<String>,
    }

    let login_sql =
        format!("SELECT {USER_PUBLIC_COLS}, password_hash FROM users WHERE username = $1");
    let row = sqlx::query_as::<_, LoginRow>(&login_sql)
        .bind(&username)
        .fetch_optional(&state.db)
        .await?;

    let invalid = || AppError::unauthorized("invalid username or password");
    let Some(LoginRow {
        user,
        password_hash: Some(hash),
    }) = row
    else {
        return Err(invalid());
    };
    if !verify_password(req.password, hash.clone()).await? {
        return Err(invalid());
    }

    // Serialize session creation with password changes so an old password cannot open a new session.
    let mut tx = state.db.begin().await?;
    sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM users WHERE id = $1 AND password_hash = $2 FOR NO KEY UPDATE",
    )
    .bind(user.id)
    .bind(hash)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(invalid)?;
    let cookie = new_session(state, &mut *tx, user.id).await?;
    tx.commit().await?;
    jar.add(cookie);
    Ok(Json(MeResp { user: Some(user) }))
}

#[handler]
pub async fn logout(Data(state): Data<&AppState>, jar: &CookieJar) -> AppResult<Json<MeResp>> {
    if let Ok(token_hash) = session_hash(jar) {
        sqlx::query("DELETE FROM sessions WHERE token_hash = $1")
            .bind(token_hash)
            .execute(&state.db)
            .await?;
    }
    clear_session_cookie(state, jar);
    Ok(Json(MeResp { user: None }))
}

#[handler]
pub async fn me(Data(state): Data<&AppState>, jar: &CookieJar) -> AppResult<Json<MeResp>> {
    let user = current_user_opt(state, jar).await?;
    Ok(Json(MeResp { user }))
}

#[handler]
pub async fn update_me(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    Json(req): Json<UpdateMeReq>,
) -> AppResult<Json<MeResp>> {
    let user = require_user(state, jar).await?;
    let display_name = match req.display_name {
        Some(v) => {
            let trimmed = v.trim();
            if trimmed.is_empty() || trimmed.chars().count() > 40 {
                return Err(AppError::bad_request("昵称须为 1–40 个字符"));
            }
            Some(trimmed.to_owned())
        }
        None => None,
    };
    let bio = match req.bio {
        Some(v) => {
            let trimmed = v.trim();
            if trimmed.chars().count() > 280 {
                return Err(AppError::bad_request("个人简介最多 280 个字符"));
            }
            Some(trimmed.to_owned())
        }
        None => None,
    };
    let avatar_hue = req.avatar_hue.map(|h| h.rem_euclid(360));

    let update_sql = format!(
        "UPDATE users SET display_name = COALESCE($1, display_name),
                          bio = COALESCE($2, bio), avatar_hue = COALESCE($3, avatar_hue)
         WHERE id = $4
         RETURNING {USER_PUBLIC_COLS}"
    );
    let updated = sqlx::query_as::<_, UserPublic>(&update_sql)
        .bind(&display_name)
        .bind(&bio)
        .bind(avatar_hue)
        .bind(user.id)
        .fetch_one(&state.db)
        .await?;

    Ok(Json(MeResp {
        user: Some(updated),
    }))
}

#[derive(FromRow)]
struct PasswordCredentials {
    user_id: Uuid,
    password_hash: Option<String>,
    github_verified: bool,
}

async fn password_credentials(
    state: &AppState,
    token_hash: &str,
) -> AppResult<PasswordCredentials> {
    sqlx::query_as::<_, PasswordCredentials>(
        "SELECT u.id AS user_id, u.password_hash,
                COALESCE(s.github_password_verified_id = u.github_id
                         AND s.github_password_verified_until > NOW(), FALSE) AS github_verified
         FROM users u JOIN sessions s ON s.user_id = u.id
         WHERE s.token_hash = $1 AND s.expires_at > NOW()",
    )
    .bind(token_hash)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::unauthorized("请先登录"))
}

#[derive(Serialize)]
pub struct PasswordStatus {
    has_password: bool,
    github_verified: bool,
}

#[handler]
pub async fn password_status(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
) -> AppResult<Json<PasswordStatus>> {
    let credentials = password_credentials(state, &session_hash(jar)?).await?;
    Ok(Json(PasswordStatus {
        has_password: credentials.password_hash.is_some(),
        github_verified: credentials.github_verified,
    }))
}

pub(crate) async fn verify_current_password(password: String, hash: &str) -> AppResult<()> {
    if password.is_empty()
        || password.len() > 128
        || !verify_password(password, hash.to_owned()).await?
    {
        return Err(AppError::bad_request("当前密码不正确"));
    }
    Ok(())
}

#[derive(Deserialize)]
pub struct ChangePasswordReq {
    current_password: Option<String>,
    new_password: String,
}

#[handler]
pub async fn change_password(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    Json(req): Json<ChangePasswordReq>,
) -> AppResult<StatusCode> {
    if !(6..=128).contains(&req.new_password.len()) {
        return Err(AppError::bad_request("新密码须为 6–128 字节"));
    }
    let token_hash = session_hash(jar)?;
    let credentials = password_credentials(state, &token_hash).await?;
    let using_github = req.current_password.is_none();
    if let Some(password) = req.current_password {
        let hash = credentials
            .password_hash
            .as_deref()
            .ok_or_else(|| AppError::bad_request("请先通过 GitHub 验证身份"))?;
        verify_current_password(password, hash).await?;
    } else if !credentials.github_verified {
        return Err(AppError::forbidden("请先通过 GitHub 验证身份"));
    }
    let new_hash = hash_password(req.new_password).await?;
    let mut tx = state.db.begin().await?;
    let updated = sqlx::query(
        "UPDATE users u SET password_hash = $1
         WHERE u.id = $2 AND u.password_hash IS NOT DISTINCT FROM $3 AND EXISTS (
           SELECT 1 FROM sessions s WHERE s.user_id = u.id AND s.token_hash = $4
             AND s.expires_at > NOW() AND (NOT $5 OR (
               s.github_password_verified_id = u.github_id AND s.github_password_verified_until > NOW()
             ))
         )",
    )
    .bind(new_hash)
    .bind(credentials.user_id)
    .bind(credentials.password_hash)
    .bind(token_hash)
    .bind(using_github)
    .execute(&mut *tx)
    .await?;
    if updated.rows_affected() == 0 {
        return Err(AppError::conflict("账号验证已失效，请重新验证"));
    }
    sqlx::query("DELETE FROM sessions WHERE user_id = $1")
        .bind(credentials.user_id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    clear_session_cookie(state, jar);
    tracing::info!(event = "password_changed", using_github);
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_usernames() {
        assert_eq!(normalize_username(" Luty_Dev ").unwrap(), "luty_dev");
        assert!(normalize_username("ab").is_err());
        assert!(normalize_username("-bad").is_err());
        assert!(normalize_username("has space").is_err());
        assert!(normalize_username("bad/slash").is_err());
    }

    #[tokio::test]
    async fn hashes_and_verifies_passwords() {
        let hash = hash_password("hunter42".into()).await.unwrap();
        assert!(
            verify_password("hunter42".into(), hash.clone())
                .await
                .unwrap()
        );
        assert!(!verify_password("wrong".into(), hash).await.unwrap());
    }
}
