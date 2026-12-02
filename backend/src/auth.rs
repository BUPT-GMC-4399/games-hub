use argon2::{
    Argon2,
    password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString, rand_core::OsRng},
};
use chrono::{DateTime, Duration, Utc};
use poem::{
    handler,
    web::{
        Data, Json,
        cookie::{Cookie, CookieJar, SameSite},
    },
};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::FromRow;
use uuid::Uuid;

use crate::{
    error::{AppError, AppResult},
    state::AppState,
};

const SESSION_COOKIE: &str = "gh_session";
const SESSION_TTL_DAYS: i64 = 30;

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct UserPublic {
    pub id: Uuid,
    pub username: String,
    pub display_name: String,
    pub bio: String,
    pub avatar_hue: i16,
    pub is_admin: bool,
    pub github_login: Option<String>,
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

fn hash_token(token: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(token.as_bytes());
    hex::encode(hasher.finalize())
}

pub(crate) async fn create_session(
    state: &AppState,
    jar: &CookieJar,
    user_id: Uuid,
) -> AppResult<()> {
    let mut raw = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut raw);
    let token = hex::encode(raw);
    let token_hash = hash_token(&token);
    let expires_at = Utc::now() + Duration::days(SESSION_TTL_DAYS);

    sqlx::query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)")
        .bind(&token_hash)
        .bind(user_id)
        .bind(expires_at)
        .execute(&state.db)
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
    jar.add(cookie);
    Ok(())
}

/// First real registered user becomes admin automatically when no admin exists yet.
pub(crate) async fn should_bootstrap_admin(state: &AppState) -> AppResult<bool> {
    let has_admin: bool =
        sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM users WHERE is_admin = TRUE)")
            .fetch_one(&state.db)
            .await?;
    Ok(!has_admin)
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
    let user = sqlx::query_as::<_, UserPublic>(
        "SELECT u.id, u.username, u.display_name, u.bio, u.avatar_hue, u.is_admin, u.github_login, u.created_at
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = $1 AND s.expires_at > NOW()",
    )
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
    let is_admin = should_bootstrap_admin(state).await?;

    let user = sqlx::query_as::<_, UserPublic>(
        "INSERT INTO users (id, username, display_name, password_hash, avatar_hue, is_admin)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, username, display_name, bio, avatar_hue, is_admin, github_login, created_at",
    )
    .bind(user_id)
    .bind(&username)
    .bind(display_name)
    .bind(&password_hash)
    .bind(avatar_hue)
    .bind(is_admin)
    .fetch_one(&state.db)
    .await
    .map_err(|e| match e {
        sqlx::Error::Database(ref db_err) if db_err.code().as_deref() == Some("23505") => {
            AppError::conflict("username is already taken")
        }
        other => AppError::from(other),
    })?;

    create_session(state, jar, user.id).await?;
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
        id: Uuid,
        username: String,
        display_name: String,
        bio: String,
        avatar_hue: i16,
        is_admin: bool,
        github_login: Option<String>,
        created_at: DateTime<Utc>,
        password_hash: String,
    }

    let row = sqlx::query_as::<_, LoginRow>(
        "SELECT id, username, display_name, bio, avatar_hue, is_admin, github_login, created_at, password_hash
         FROM users WHERE username = $1",
    )
    .bind(&username)
    .fetch_optional(&state.db)
    .await?;

    let Some(row) = row else {
        return Err(AppError::unauthorized("invalid username or password"));
    };

    if !verify_password(req.password, row.password_hash).await? {
        return Err(AppError::unauthorized("invalid username or password"));
    }

    create_session(state, jar, row.id).await?;
    Ok(Json(MeResp {
        user: Some(UserPublic {
            id: row.id,
            username: row.username,
            display_name: row.display_name,
            bio: row.bio,
            avatar_hue: row.avatar_hue,
            is_admin: row.is_admin,
            github_login: row.github_login,
            created_at: row.created_at,
        }),
    }))
}

#[handler]
pub async fn logout(Data(state): Data<&AppState>, jar: &CookieJar) -> AppResult<Json<MeResp>> {
    if let Some(cookie) = jar.get(SESSION_COOKIE) {
        let token_hash = hash_token(cookie.value_str());
        sqlx::query("DELETE FROM sessions WHERE token_hash = $1")
            .bind(&token_hash)
            .execute(&state.db)
            .await?;
    }
    let mut cleared = Cookie::new_with_str(SESSION_COOKIE, "");
    cleared.set_http_only(true);
    cleared.set_same_site(SameSite::Lax);
    cleared.set_path("/api");
    cleared.set_max_age(std::time::Duration::from_secs(0));
    jar.add(cleared);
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
                return Err(AppError::bad_request("display name must be 1-40 chars"));
            }
            trimmed.to_owned()
        }
        None => user.display_name,
    };
    let bio = match req.bio {
        Some(v) => {
            let trimmed = v.trim();
            if trimmed.chars().count() > 280 {
                return Err(AppError::bad_request("bio is too long (max 280)"));
            }
            trimmed.to_owned()
        }
        None => user.bio,
    };
    let avatar_hue = req
        .avatar_hue
        .map(|h| h.rem_euclid(360))
        .unwrap_or(user.avatar_hue);

    let updated = sqlx::query_as::<_, UserPublic>(
        "UPDATE users SET display_name = $1, bio = $2, avatar_hue = $3
         WHERE id = $4
         RETURNING id, username, display_name, bio, avatar_hue, is_admin, github_login, created_at",
    )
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
