use chrono::{DateTime, Utc};
use poem::{
    IntoResponse, Request, Response, handler,
    http::{HeaderValue, StatusCode, header},
    web::{Data, Json, Path, cookie::CookieJar},
};
use rand::{RngCore, rngs::OsRng};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, PgPool};
use uuid::Uuid;

use crate::{
    auth::{hash_token, require_user},
    error::{AppError, AppResult},
    state::AppState,
};

const TOKEN_PREFIX: &str = "ghm_";
const TOKEN_BYTES: usize = 32;

#[derive(Serialize, FromRow)]
pub(crate) struct McpToken {
    id: Uuid,
    name: String,
    expires_at: DateTime<Utc>,
}

#[derive(Deserialize)]
pub(crate) struct CreateToken {
    name: String,
}

/// These credentials authorize personal game operations only.
pub(crate) async fn bearer_owner(db: &PgPool, req: &Request) -> AppResult<Option<Uuid>> {
    let Some(header) = req.headers().get(header::AUTHORIZATION) else {
        return Ok(None);
    };
    let invalid = || AppError::unauthorized("invalid, expired, or revoked MCP token");
    let (scheme, token) = header
        .to_str()
        .ok()
        .and_then(|value| value.split_once(' '))
        .ok_or_else(invalid)?;
    if !scheme.eq_ignore_ascii_case("Bearer")
        || !token.strip_prefix(TOKEN_PREFIX).is_some_and(|secret| {
            secret.len() == TOKEN_BYTES * 2 && secret.bytes().all(|byte| byte.is_ascii_hexdigit())
        })
    {
        return Err(invalid());
    }

    sqlx::query_scalar(
        "SELECT user_id FROM mcp_tokens WHERE token_hash = $1 AND expires_at > now()",
    )
    .bind(hash_token(token))
    .fetch_optional(db)
    .await?
    .map(Some)
    .ok_or_else(invalid)
}

#[handler]
pub(crate) async fn list(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
) -> AppResult<Json<Vec<McpToken>>> {
    let user = require_user(state, jar).await?;
    let tokens = sqlx::query_as(
        "SELECT id, name, expires_at FROM mcp_tokens WHERE user_id = $1 ORDER BY expires_at DESC, id",
    )
    .bind(user.id)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(tokens))
}

#[handler]
pub(crate) async fn create(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    Json(req): Json<CreateToken>,
) -> AppResult<Response> {
    let user = require_user(state, jar).await?;
    let name = req.name.trim();
    if name.is_empty() || name.chars().count() > 60 {
        return Err(AppError::bad_request("令牌名称须为 1–60 个字符"));
    }

    let mut raw = [0; TOKEN_BYTES];
    OsRng.try_fill_bytes(&mut raw).map_err(AppError::internal)?;
    let token = format!("{TOKEN_PREFIX}{}", hex::encode(raw));
    let mut tx = state.db.begin().await?;
    sqlx::query("SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE")
        .bind(user.id)
        .fetch_one(&mut *tx)
        .await?;
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM mcp_tokens WHERE user_id = $1")
        .bind(user.id)
        .fetch_one(&mut *tx)
        .await?;
    if count >= 20 {
        return Err(AppError::conflict(
            "每个账号最多保留 20 个 MCP 令牌，请先撤销旧令牌",
        ));
    }
    let info: McpToken = sqlx::query_as(
        "INSERT INTO mcp_tokens (id, user_id, name, token_hash, expires_at)
         VALUES ($1, $2, $3, $4, now() + interval '90 days') RETURNING id, name, expires_at",
    )
    .bind(Uuid::new_v4())
    .bind(user.id)
    .bind(name)
    .bind(hash_token(&token))
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    tracing::info!(event = "mcp_token_created", token_id = %info.id);

    let mut response = (
        StatusCode::CREATED,
        Json(serde_json::json!({ "info": info, "token": token })),
    )
        .into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

#[handler]
pub(crate) async fn revoke(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    let user = require_user(state, jar).await?;
    let deleted = sqlx::query("DELETE FROM mcp_tokens WHERE id = $1 AND user_id = $2")
        .bind(id)
        .bind(user.id)
        .execute(&state.db)
        .await?;
    if deleted.rows_affected() == 0 {
        return Err(AppError::not_found("MCP 令牌不存在"));
    }
    tracing::info!(event = "mcp_token_revoked", token_id = %id);
    Ok(StatusCode::NO_CONTENT)
}
