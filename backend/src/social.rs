use chrono::{DateTime, Utc};
use poem::{
    handler,
    http::StatusCode,
    web::{Data, Json, Path as PathParam, cookie::CookieJar},
};
use serde::{Deserialize, Serialize};
use sqlx::FromRow;
use uuid::Uuid;

use crate::{
    auth::{UserPublic, current_user_opt, require_user},
    error::{AppError, AppResult},
    games::{GameCardResp, GameItem},
    state::AppState,
};

#[derive(Debug, Serialize)]
pub struct LikeToggleResp {
    pub liked: bool,
    pub like_count: i64,
}

#[derive(Debug, Serialize, FromRow)]
pub struct CommentItem {
    pub id: Uuid,
    pub game_id: Uuid,
    pub body: String,
    pub created_at: DateTime<Utc>,
    pub user_id: Uuid,
    pub username: String,
    pub display_name: String,
    pub avatar_hue: i16,
    pub avatar_version: Option<Uuid>,
}

#[derive(Debug, Deserialize)]
pub struct CreateCommentReq {
    pub body: String,
}

#[derive(Debug, Serialize)]
pub struct FollowToggleResp {
    pub following: bool,
    pub follower_count: i64,
}

#[derive(Debug, Serialize)]
pub struct ProfileResp {
    pub user: UserPublic,
    pub follower_count: i64,
    pub following_count: i64,
    pub game_count: i64,
    pub total_plays: i64,
    pub total_likes: i64,
    pub is_following: bool,
    pub games: Vec<GameCardResp>,
    pub liked_games: Vec<GameCardResp>,
}

#[handler]
pub async fn toggle_like(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    PathParam(slug): PathParam<String>,
) -> AppResult<Json<LikeToggleResp>> {
    let user = require_user(state, jar).await?;
    let mut tx = state.db.begin().await?;
    // Keep the toggle and its count ordered with other changes to this game.
    let game_id: Uuid = sqlx::query_scalar(
        "SELECT id FROM available_games WHERE slug = $1 AND status = 'published' AND ($2 OR 'normal' = ANY(space_tags)) FOR NO KEY UPDATE",
    )
    .bind(&slug)
    .bind(user.can_access_private_space)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::not_found("game not found"))?;

    let deleted = sqlx::query("DELETE FROM game_likes WHERE user_id = $1 AND game_id = $2")
        .bind(user.id)
        .bind(game_id)
        .execute(&mut *tx)
        .await?
        .rows_affected();

    let liked = if deleted > 0 {
        false
    } else {
        sqlx::query("INSERT INTO game_likes (user_id, game_id) VALUES ($1, $2)")
            .bind(user.id)
            .bind(game_id)
            .execute(&mut *tx)
            .await?;
        true
    };

    let like_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM game_likes WHERE game_id = $1")
        .bind(game_id)
        .fetch_one(&mut *tx)
        .await?;
    tx.commit().await?;

    Ok(Json(LikeToggleResp { liked, like_count }))
}

#[handler]
pub async fn list_comments(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    PathParam(slug): PathParam<String>,
) -> AppResult<Json<Vec<CommentItem>>> {
    let can_access_private_space = current_user_opt(state, jar)
        .await?
        .is_some_and(|u| u.can_access_private_space);
    let game_id: Uuid = sqlx::query_scalar(
        "SELECT id FROM available_games WHERE slug = $1 AND status = 'published' AND ($2 OR 'normal' = ANY(space_tags))",
    )
    .bind(&slug)
    .bind(can_access_private_space)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::not_found("game not found"))?;

    let rows = sqlx::query_as::<_, CommentItem>(
        "SELECT c.id, c.game_id, c.body, c.created_at,
                u.id AS user_id, u.username, u.display_name, u.avatar_hue, u.avatar_version
         FROM comments c
         JOIN users u ON u.id = c.user_id
         WHERE c.game_id = $1
         ORDER BY c.created_at DESC
         LIMIT 200",
    )
    .bind(game_id)
    .fetch_all(&state.db)
    .await?;

    Ok(Json(rows))
}

#[handler]
pub async fn create_comment(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    PathParam(slug): PathParam<String>,
    Json(req): Json<CreateCommentReq>,
) -> AppResult<Json<CommentItem>> {
    let user = require_user(state, jar).await?;
    let body = req.body.trim();
    if body.is_empty() || body.chars().count() > 1000 {
        return Err(AppError::bad_request("comment must be 1-1000 characters"));
    }

    let game_id: Uuid = sqlx::query_scalar(
        "SELECT id FROM available_games WHERE slug = $1 AND status = 'published' AND ($2 OR 'normal' = ANY(space_tags))",
    )
    .bind(&slug)
    .bind(user.can_access_private_space)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::not_found("game not found"))?;

    let id = Uuid::new_v4();
    let created_at: DateTime<Utc> = sqlx::query_scalar(
        "INSERT INTO comments (id, game_id, user_id, body) VALUES ($1, $2, $3, $4) RETURNING created_at",
    )
    .bind(id)
    .bind(game_id)
    .bind(user.id)
    .bind(body)
    .fetch_one(&state.db)
    .await?;

    Ok(Json(CommentItem {
        id,
        game_id,
        body: body.to_owned(),
        created_at,
        user_id: user.id,
        username: user.username,
        display_name: user.display_name,
        avatar_hue: user.avatar_hue,
        avatar_version: user.avatar_version,
    }))
}

#[handler]
pub async fn delete_comment(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    PathParam(comment_id): PathParam<Uuid>,
) -> AppResult<StatusCode> {
    let user = require_user(state, jar).await?;

    #[derive(FromRow)]
    struct OwnerCheck {
        comment_author: Uuid,
        game_author: Uuid,
    }

    let check = sqlx::query_as::<_, OwnerCheck>(
        "SELECT c.user_id AS comment_author, g.author_id AS game_author
         FROM comments c
         JOIN available_games g ON g.id = c.game_id
         WHERE c.id = $1 AND g.status = 'published'",
    )
    .bind(comment_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::not_found("comment not found"))?;

    if check.comment_author != user.id && check.game_author != user.id {
        return Err(AppError::forbidden("cannot delete this comment"));
    }

    sqlx::query("DELETE FROM comments WHERE id = $1")
        .bind(comment_id)
        .execute(&state.db)
        .await?;

    Ok(StatusCode::NO_CONTENT)
}

#[handler]
pub async fn toggle_follow(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    PathParam(username): PathParam<String>,
) -> AppResult<Json<FollowToggleResp>> {
    let viewer = require_user(state, jar).await?;
    let mut tx = state.db.begin().await?;
    let target_id: Uuid =
        sqlx::query_scalar("SELECT id FROM users WHERE username = $1 FOR NO KEY UPDATE")
            .bind(username.trim().to_ascii_lowercase())
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(|| AppError::not_found("user not found"))?;

    if target_id == viewer.id {
        return Err(AppError::bad_request("you cannot follow yourself"));
    }

    let deleted = sqlx::query("DELETE FROM follows WHERE follower_id = $1 AND followee_id = $2")
        .bind(viewer.id)
        .bind(target_id)
        .execute(&mut *tx)
        .await?
        .rows_affected();

    let following = if deleted > 0 {
        false
    } else {
        sqlx::query("INSERT INTO follows (follower_id, followee_id) VALUES ($1, $2)")
            .bind(viewer.id)
            .bind(target_id)
            .execute(&mut *tx)
            .await?;
        true
    };

    let follower_count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM follows WHERE followee_id = $1")
            .bind(target_id)
            .fetch_one(&mut *tx)
            .await?;
    tx.commit().await?;

    Ok(Json(FollowToggleResp {
        following,
        follower_count,
    }))
}

#[handler]
pub async fn get_profile(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    PathParam(username): PathParam<String>,
) -> AppResult<Json<ProfileResp>> {
    let viewer = current_user_opt(state, jar).await?;
    let viewer_id = viewer.as_ref().map(|u| u.id);
    let can_access_private_space = viewer.as_ref().is_some_and(|u| u.can_access_private_space);
    let uname = username.trim().to_ascii_lowercase();

    let user_sql = format!(
        "SELECT {} FROM users WHERE username = $1",
        crate::auth::USER_PUBLIC_COLS
    );
    let user = sqlx::query_as::<_, UserPublic>(&user_sql)
        .bind(&uname)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| AppError::not_found("creator not found"))?;

    #[derive(FromRow)]
    struct StatsRow {
        follower_count: i64,
        following_count: i64,
        game_count: i64,
        total_plays: i64,
        total_likes: i64,
        is_following: bool,
    }

    let stats = sqlx::query_as::<_, StatsRow>(
        "SELECT
            (SELECT COUNT(*) FROM follows WHERE followee_id = $1) AS follower_count,
            (SELECT COUNT(*) FROM follows WHERE follower_id = $1) AS following_count,
            (SELECT COUNT(*) FROM games WHERE author_id = $1 AND NOT event_only AND status = 'published' AND ($3 OR 'normal' = ANY(space_tags))) AS game_count,
            COALESCE((SELECT SUM(play_count)::bigint FROM games WHERE author_id = $1 AND NOT event_only AND status = 'published' AND ($3 OR 'normal' = ANY(space_tags))), 0) AS total_plays,
            (SELECT COUNT(*) FROM game_likes gl JOIN games g ON g.id = gl.game_id
             WHERE g.author_id = $1 AND NOT g.event_only AND g.status = 'published' AND ($3 OR 'normal' = ANY(g.space_tags))) AS total_likes,
            CASE WHEN $2::uuid IS NULL THEN FALSE ELSE EXISTS (
                SELECT 1 FROM follows WHERE follower_id = $2 AND followee_id = $1
            ) END AS is_following",
    )
    .bind(user.id)
    .bind(viewer_id)
    .bind(can_access_private_space)
    .fetch_one(&state.db)
    .await?;

    let games = published_games_by(state, user.id, viewer_id, can_access_private_space).await?;

    let liked_games = sqlx::query_as::<_, GameItem>(
        "SELECT
            g.windows_bundle_id, g.windows_entry_file, g.windows_size_bytes,
            (g.showcase->'android'->>'file') IS NOT NULL AS has_android,
            g.id, g.slug, g.title, g.summary, g.kind, g.category, g.tags, g.space_tags, g.event_only, NULL::uuid AS submission_event_id,
            COALESCE((SELECT tags FROM game_event_tags WHERE game_id=g.id),'[]'::jsonb) AS event_tags,
            g.cover_file, g.entry_file, g.file_size_bytes, g.play_count, g.status, g.bundle_id,
            (SELECT COUNT(*) FROM game_likes gl WHERE gl.game_id = g.id) AS like_count,
            (SELECT COUNT(*) FROM comments c WHERE c.game_id = g.id) AS comment_count,
            CASE WHEN $2::uuid IS NULL THEN FALSE ELSE EXISTS (
                SELECT 1 FROM game_likes gl WHERE gl.game_id = g.id AND gl.user_id = $2
            ) END AS liked_by_me,
            g.created_at, g.updated_at,
            u.id AS author_id, u.username AS author_username,
            u.display_name AS author_display_name, u.avatar_hue AS author_avatar_hue, u.avatar_version AS author_avatar_version
         FROM game_likes myl
         JOIN games g ON g.id = myl.game_id
         JOIN users u ON u.id = g.author_id
         WHERE myl.user_id = $1 AND NOT g.event_only AND g.status = 'published'
           AND ($3 OR 'normal' = ANY(g.space_tags))
         ORDER BY myl.created_at DESC
         LIMIT 24",
    )
    .bind(user.id)
    .bind(viewer_id)
    .bind(can_access_private_space)
    .fetch_all(&state.db)
    .await?;

    Ok(Json(ProfileResp {
        user,
        follower_count: stats.follower_count,
        following_count: stats.following_count,
        game_count: stats.game_count,
        total_plays: stats.total_plays,
        total_likes: stats.total_likes,
        is_following: stats.is_following,
        games,
        liked_games: liked_games.into_iter().map(GameCardResp::from).collect(),
    }))
}

async fn published_games_by(
    state: &AppState,
    author_id: Uuid,
    viewer_id: Option<Uuid>,
    include_private_space: bool,
) -> AppResult<Vec<GameCardResp>> {
    let games = sqlx::query_as::<_, GameItem>(
        "SELECT
            g.windows_bundle_id, g.windows_entry_file, g.windows_size_bytes,
            (g.showcase->'android'->>'file') IS NOT NULL AS has_android,
            g.id, g.slug, g.title, g.summary, g.kind, g.category, g.tags, g.space_tags, g.event_only, NULL::uuid AS submission_event_id,
            COALESCE((SELECT tags FROM game_event_tags WHERE game_id=g.id),'[]'::jsonb) AS event_tags,
            g.cover_file, g.entry_file, g.file_size_bytes, g.play_count, g.status, g.bundle_id,
            (SELECT COUNT(*) FROM game_likes gl WHERE gl.game_id = g.id) AS like_count,
            (SELECT COUNT(*) FROM comments c WHERE c.game_id = g.id) AS comment_count,
            CASE WHEN $2::uuid IS NULL THEN FALSE ELSE EXISTS (
                SELECT 1 FROM game_likes gl WHERE gl.game_id = g.id AND gl.user_id = $2
            ) END AS liked_by_me,
            g.created_at, g.updated_at,
            u.id AS author_id, u.username AS author_username,
            u.display_name AS author_display_name, u.avatar_hue AS author_avatar_hue, u.avatar_version AS author_avatar_version
         FROM games g
         JOIN users u ON u.id = g.author_id
         WHERE g.author_id = $1 AND NOT g.event_only AND g.status = 'published'
           AND ($3 OR 'normal' = ANY(g.space_tags))
         ORDER BY g.created_at DESC",
    )
    .bind(author_id)
    .bind(viewer_id)
    .bind(include_private_space)
    .fetch_all(&state.db)
    .await?;
    Ok(games.into_iter().map(GameCardResp::from).collect())
}

#[handler]
pub async fn dashboard(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
) -> AppResult<Json<Vec<GameCardResp>>> {
    let user = require_user(state, jar).await?;
    Ok(Json(
        published_games_by(state, user.id, Some(user.id), true).await?,
    ))
}
