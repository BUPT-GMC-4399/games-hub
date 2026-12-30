use chrono::{DateTime, Utc};
use poem::{
    IntoResponse, Request, Response, handler,
    http::{StatusCode, header},
    web::{Data, Json, Multipart, Path, Query, cookie::CookieJar},
};
use serde::{Deserialize, Serialize};
use sqlx::FromRow;
use uuid::Uuid;

use crate::{
    auth::require_user,
    error::{AppError, AppResult},
    games::AI_SLOP_CATEGORY,
    images::normalize_png,
    state::AppState,
};

const MAX_IMAGE_BYTES: usize = 4 * 1024 * 1024;
pub const MAX_REQUEST_BYTES: usize = MAX_IMAGE_BYTES + 16 * 1024;
const PAGE_SIZE: i64 = 20;

fn screenshot_png(bytes: &[u8]) -> AppResult<Vec<u8>> {
    let too_large = || AppError::new(StatusCode::PAYLOAD_TOO_LARGE, "截图不能超过 4 MiB");
    if bytes.len() > MAX_IMAGE_BYTES {
        return Err(too_large());
    }
    let image = normalize_png(
        bytes,
        8 * 1024 * 1024,
        |w, h| w <= 1600 && h <= 1600 && w * h <= 1_000_000,
        "请提供有效的 PNG 截图（最长边 1600 像素，最多 100 万像素）",
    )?;
    if image.len() > MAX_IMAGE_BYTES {
        return Err(too_large());
    }
    Ok(image)
}

#[handler]
pub async fn submit(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    Path(game_id): Path<Uuid>,
    req: &Request,
    mut form: Multipart,
) -> AppResult<StatusCode> {
    // The sandbox can submit plain forms, but cannot set this header cross-origin.
    if req.header("x-games-hub-feedback") != Some("1") {
        return Err(AppError::forbidden("请从试玩页提交反馈"));
    }
    let user = require_user(state, jar).await?;
    let invalid = || AppError::bad_request("反馈格式错误");
    let mut kind = None;
    let mut description = None;
    let mut image = None;
    while let Some(field) = form.next_field().await.map_err(|_| invalid())? {
        match field.name() {
            Some("kind") if kind.is_none() => {
                kind = Some(field.text().await.map_err(|_| invalid())?)
            }
            Some("description") if description.is_none() => {
                description = Some(field.text().await.map_err(|_| invalid())?)
            }
            Some("screenshot") if image.is_none() => {
                image = Some(field.bytes().await.map_err(|_| invalid())?)
            }
            _ => return Err(invalid()),
        }
    }
    let description = description.as_deref().unwrap_or_default().trim();
    if description.is_empty() || description.chars().count() > 2000 || description.contains('\0') {
        return Err(AppError::bad_request("请填写 1 到 2000 字的描述"));
    }
    let kind = kind.as_deref().ok_or_else(invalid)?;
    let mut tx = state.db.begin().await?;
    // Keep visibility and category stable until the feedback is saved.
    let category = sqlx::query_scalar::<_, String>(
        "SELECT category FROM available_games WHERE id = $1 AND status = 'published'
         AND ($2 OR 'normal' = ANY(space_tags)) FOR SHARE",
    )
    .bind(game_id)
    .bind(user.can_access_private_space)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::not_found("作品已下架或不存在"))?;
    if kind == "bug" && category == AI_SLOP_CATEGORY {
        return Err(AppError::forbidden(
            "AI-Slop 作品仅接受建议，不支持 Bug 反馈",
        ));
    }

    let png = match (kind, image) {
        ("suggestion", None) => None,
        ("bug", Some(bytes)) => Some(
            tokio::task::spawn_blocking(move || screenshot_png(&bytes))
                .await
                .map_err(AppError::internal)??,
        ),
        ("bug", None) => return Err(AppError::bad_request("请附上游戏截图")),
        _ => return Err(invalid()),
    };

    // Serialize concurrent submissions per player before checking the upload budget.
    sqlx::query("SELECT id FROM users WHERE id = $1 FOR UPDATE")
        .bind(user.id)
        .execute(&mut *tx)
        .await?;
    let recent: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM game_feedback WHERE user_id = $1 AND created_at > NOW() - INTERVAL '10 minutes'"
    ).bind(user.id).fetch_one(&mut *tx).await?;
    if recent >= 10 {
        return Err(AppError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "提交过于频繁，请稍后再试",
        ));
    }
    sqlx::query(
        "INSERT INTO game_feedback (id, game_id, user_id, kind, description, screenshot_png)
         VALUES ($1, $2, $3, $4, $5, $6)",
    )
    .bind(Uuid::new_v4())
    .bind(game_id)
    .bind(user.id)
    .bind(kind)
    .bind(description)
    .bind(png)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct InboxQuery {
    game_id: Option<Uuid>,
    offset: Option<u32>,
}

#[derive(Serialize, FromRow)]
struct Feedback {
    id: Uuid,
    game_title: String,
    username: String,
    kind: String,
    description: String,
    created_at: DateTime<Utc>,
}

#[handler]
pub async fn inbox(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    Query(query): Query<InboxQuery>,
) -> AppResult<Response> {
    let user = require_user(state, jar).await?;
    let mut items = sqlx::query_as::<_, Feedback>(
        "SELECT f.id, g.title AS game_title, u.username, f.kind, f.description, f.created_at
         FROM game_feedback f
         JOIN games g ON f.game_id = g.id
         JOIN users u ON f.user_id = u.id
         WHERE g.author_id = $1 AND ($2::uuid IS NULL OR g.id = $2)
         ORDER BY f.created_at DESC, f.id DESC LIMIT $3 OFFSET $4",
    )
    .bind(user.id)
    .bind(query.game_id)
    .bind(PAGE_SIZE + 1)
    .bind(i64::from(query.offset.unwrap_or_default()))
    .fetch_all(&state.db)
    .await?;
    let more = items.len() > PAGE_SIZE as usize;
    items.truncate(PAGE_SIZE as usize);
    Ok(
        Json(serde_json::json!({ "items": items, "has_more": more }))
            .with_header(header::CACHE_CONTROL, "private, no-store")
            .into_response(),
    )
}

#[handler]
pub async fn screenshot(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    Path(id): Path<Uuid>,
) -> AppResult<Response> {
    let user = require_user(state, jar).await?;
    let bytes: Vec<u8> = sqlx::query_scalar(
        "SELECT f.screenshot_png FROM game_feedback f JOIN games g ON g.id = f.game_id
         WHERE f.id = $1 AND g.author_id = $2 AND f.screenshot_png IS NOT NULL",
    )
    .bind(id)
    .bind(user.id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::not_found("截图不存在"))?;
    Ok(Response::builder()
        .content_type("image/png")
        .header(header::CACHE_CONTROL, "private, no-store")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header("Cross-Origin-Resource-Policy", "same-origin")
        .body(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{auth, github_games::GithubGames, state::AppConfig};
    use poem::{
        Endpoint, EndpointExt, Route, get,
        http::Method,
        middleware::{CookieJarManager, SizeLimit},
        post,
    };
    use std::sync::Arc;

    fn png(width: u32, height: u32) -> Vec<u8> {
        let mut bytes = Vec::new();
        let mut encoder = png::Encoder::new(&mut bytes, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder
            .write_header()
            .unwrap()
            .write_image_data(&vec![80; (width * height * 4) as usize])
            .unwrap();
        bytes
    }

    #[test]
    fn rejects_invalid_or_oversized_screenshots() {
        assert!(screenshot_png(&png(1280, 720)).is_ok());
        assert!(screenshot_png(&png(1601, 1)).is_err());
        assert!(screenshot_png(&png(1001, 1000)).is_err());
        assert!(screenshot_png(b"not a png").is_err());
        assert!(screenshot_png(&vec![0; MAX_IMAGE_BYTES + 1]).is_err());
    }

    #[sqlx::test(migrations = "./migrations")]
    #[ignore = "requires a local PostgreSQL DATABASE_URL"]
    async fn feedback_and_screenshots_are_private_to_the_creator(db: sqlx::PgPool) {
        let tmp = tempfile::tempdir().unwrap();
        let state = AppState {
            db: db.clone(),
            http: reqwest::Client::new(),
            github_games: Arc::new(GithubGames::default()),
            cfg: Arc::new(AppConfig {
                data_dir: tmp.path().to_owned(),
                frontend_dir: tmp.path().join("frontend"),
                docs_dir: tmp.path().join("docs"),
                cookie_secure: false,
            }),
        };
        let author = Uuid::new_v4();
        let player = Uuid::new_v4();
        let game = Uuid::new_v4();
        let mut cookies = Vec::new();
        for (id, name) in [(author, "creator"), (player, "player")] {
            sqlx::query(
                "INSERT INTO users (id,username,display_name,password_hash) VALUES ($1,$2,$2,'')",
            )
            .bind(id)
            .bind(name)
            .execute(&db)
            .await
            .unwrap();
            let cookie = auth::new_session(&state, &db, id).await.unwrap();
            cookies.push(format!("{}={}", cookie.name(), cookie.value_str()));
        }
        sqlx::query("INSERT INTO games (id,bundle_id,author_id,slug,title,kind) VALUES ($1,$1,$2,'demo','Demo','single_html')")
            .bind(game).bind(author).execute(&db).await.unwrap();
        let app = Route::new()
            .at(
                "/feedback/:id",
                post(submit).with(SizeLimit::new(MAX_REQUEST_BYTES)),
            )
            .at("/inbox", get(inbox))
            .at("/image/:id", get(screenshot))
            .with(CookieJarManager::new())
            .data(state);
        let send = |kind: &str, text: &str, image: Option<&[u8]>| {
            let mut body = format!("--test\r\nContent-Disposition: form-data; name=\"kind\"\r\n\r\n{kind}\r\n--test\r\nContent-Disposition: form-data; name=\"description\"\r\n\r\n{text}").into_bytes();
            if let Some(bytes) = image {
                body.extend_from_slice(b"\r\n--test\r\nContent-Disposition: form-data; name=\"screenshot\"; filename=\"test.png\"\r\nContent-Type: image/png\r\n\r\n");
                body.extend_from_slice(bytes);
            }
            body.extend_from_slice(b"\r\n--test--\r\n");
            app.get_response(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/feedback/{game}").parse().unwrap())
                    .header("cookie", cookies[1].as_str())
                    .header("x-games-hub-feedback", "1")
                    .header("content-type", "multipart/form-data; boundary=test")
                    .header("content-length", body.len())
                    .body(body),
            )
        };
        assert_eq!(
            send("suggestion", "  ", None).await.status(),
            StatusCode::BAD_REQUEST
        );
        assert_eq!(
            send("bug", "issue", None).await.status(),
            StatusCode::BAD_REQUEST
        );
        assert_eq!(
            send("bug", "issue", Some(b"fake")).await.status(),
            StatusCode::BAD_REQUEST
        );
        assert_eq!(
            send("suggestion", "hello", None).await.status(),
            StatusCode::NO_CONTENT
        );
        assert_eq!(
            send("bug", "issue", Some(&png(64, 64))).await.status(),
            StatusCode::NO_CONTENT
        );

        let load = |url: &str, viewer: usize| {
            app.get_response(
                Request::builder()
                    .uri(url.parse().unwrap())
                    .header("cookie", cookies[viewer].as_str())
                    .finish(),
            )
        };
        let list = load("/inbox", 0)
            .await
            .into_body()
            .into_json::<serde_json::Value>()
            .await
            .unwrap();
        let items = list["items"].as_array().unwrap();
        assert_eq!(items.len(), 2);
        let bug = items.iter().find(|row| row["kind"] == "bug").unwrap();
        assert_eq!(bug["description"], "issue");
        let path = format!("/image/{}", bug["id"].as_str().unwrap());
        let image = load(&path, 0).await;
        assert_eq!(image.header(header::CONTENT_TYPE), Some("image/png"));
        assert_eq!(
            image.header(header::CACHE_CONTROL),
            Some("private, no-store")
        );
        assert_eq!(load(&path, 1).await.status(), StatusCode::NOT_FOUND);
        let hidden = load("/inbox", 1)
            .await
            .into_body()
            .into_json::<serde_json::Value>()
            .await
            .unwrap();
        assert_eq!(hidden["items"].as_array().unwrap().len(), 0);

        sqlx::query("UPDATE games SET category='AI-Slop' WHERE id=$1")
            .bind(game)
            .execute(&db)
            .await
            .unwrap();
        assert_eq!(
            send("bug", "issue", Some(&png(64, 64))).await.status(),
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            send("suggestion", "idea", None).await.status(),
            StatusCode::NO_CONTENT
        );
        // A category change must not delete the creator's previous reports.
        assert_eq!(load(&path, 0).await.status(), StatusCode::OK);
        sqlx::query("UPDATE games SET space_tags=ARRAY['restricted'] WHERE id=$1")
            .bind(game)
            .execute(&db)
            .await
            .unwrap();
        assert_eq!(
            send("suggestion", "private", None).await.status(),
            StatusCode::NOT_FOUND
        );
        sqlx::query("UPDATE games SET status='draft', space_tags=ARRAY['normal'] WHERE id=$1")
            .bind(game)
            .execute(&db)
            .await
            .unwrap();
        assert_eq!(
            send("suggestion", "draft", None).await.status(),
            StatusCode::NOT_FOUND
        );
    }
}
