use chrono::{DateTime, Utc};
use poem::{
    IntoResponse, Request, Response, handler,
    http::{StatusCode, header},
    web::{Data, Json, Path, Query, cookie::CookieJar},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::FromRow;
use uuid::Uuid;

use crate::{
    auth::require_user,
    error::{AppError, AppResult},
    state::AppState,
};

const MAX_BYTES: usize = 256 * 1024;
pub const MAX_REQUEST_BYTES: usize = MAX_BYTES + 2048;
const SLOTS: i64 = 32;
const PAGE_SIZE: i64 = 10;

#[derive(Deserialize)]
pub struct PlayerRequest {
    kind: String,
    #[serde(flatten)]
    operation: Operation,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
enum Operation {
    List,
    Load {
        slot: String,
    },
    Save {
        slot: String,
        data: Value,
        version: Option<Uuid>,
    },
    Delete {
        slot: String,
        version: Uuid,
    },
}

impl Operation {
    fn slot(&self) -> AppResult<&str> {
        let slot = match self {
            Self::List => return Ok(""),
            Self::Load { slot } | Self::Save { slot, .. } | Self::Delete { slot, .. } => slot,
        };
        if slot.trim().is_empty()
            || slot != slot.trim()
            || slot.chars().count() > 64
            || slot.chars().any(char::is_control)
        {
            return Err(AppError::bad_request(
                "名称须为 1 到 64 个字符，首尾不能包含空白",
            ));
        }
        Ok(slot)
    }
}

#[derive(Serialize, FromRow)]
struct Slot {
    slot: String,
    version: Uuid,
    bytes: i32,
    updated_at: DateTime<Utc>,
}

fn private(value: Value) -> Response {
    Json(value)
        .with_header(header::CACHE_CONTROL, "private, no-store")
        .into_response()
}

fn conflict() -> AppError {
    AppError::conflict("数据已更改，请重新读取后再操作")
}

#[handler]
pub async fn data(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    Path(game): Path<Uuid>,
    req: &Request,
    Json(PlayerRequest { kind, operation }): Json<PlayerRequest>,
) -> AppResult<Response> {
    let user = require_user(state, jar).await?.id;
    // Reject stale tabs after an account switch, and simple cross-origin forms.
    if req.header("x-games-hub-player") != Some(&user.to_string()) {
        return Err(AppError::forbidden("登录状态已变化，请刷新页面"));
    }
    if !matches!(kind.as_str(), "save" | "custom") {
        return Err(AppError::bad_request("未知数据类型"));
    }
    let slot = operation.slot()?;
    let mut tx = state.db.begin().await?;
    sqlx::query("SELECT id FROM games WHERE id = $1 AND status = 'published' FOR SHARE")
        .bind(game)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| AppError::not_found("作品不存在"))?;

    let result = match &operation {
        Operation::List => {
            let rows = sqlx::query_as::<_, Slot>(
                "SELECT slot, version, octet_length(data::text) AS bytes, updated_at
                 FROM game_saves WHERE user_id=$1 AND game_id=$2 AND kind=$3
                 ORDER BY updated_at DESC, slot",
            )
            .bind(user)
            .bind(game)
            .bind(&kind)
            .fetch_all(&mut *tx)
            .await?;
            json!(rows)
        }
        Operation::Load { .. } => {
            let row: Option<(String, Uuid)> = sqlx::query_as(
                "SELECT data::text, version FROM game_saves
                 WHERE user_id=$1 AND game_id=$2 AND kind=$3 AND slot=$4",
            )
            .bind(user)
            .bind(game)
            .bind(&kind)
            .bind(slot)
            .fetch_optional(&mut *tx)
            .await?;
            match row {
                Some((payload, version)) => {
                    let data: Value = serde_json::from_str(&payload).map_err(AppError::internal)?;
                    json!({ "data": data, "version": version })
                }
                None => Value::Null,
            }
        }
        Operation::Save { data, version, .. } => {
            let payload = data.to_string();
            if payload.len() > MAX_BYTES {
                return Err(AppError::new(
                    StatusCode::PAYLOAD_TOO_LARGE,
                    "每条数据最多 256 KiB",
                ));
            }
            // Fresh IDs also reject stale edits after a slot was deleted and recreated.
            let next = Uuid::new_v4();
            if let Some(previous) = version {
                let changed = sqlx::query(
                    "UPDATE game_saves SET data=$5::json, version=$6, updated_at=NOW()
                     WHERE user_id=$1 AND game_id=$2 AND kind=$3 AND slot=$4 AND version=$7",
                )
                .bind(user)
                .bind(game)
                .bind(&kind)
                .bind(slot)
                .bind(payload)
                .bind(next)
                .bind(previous)
                .execute(&mut *tx)
                .await?;
                if changed.rows_affected() == 0 {
                    return Err(conflict());
                }
            } else {
                // Serialize quota checks for concurrent creates by this player.
                sqlx::query("SELECT id FROM users WHERE id=$1 FOR UPDATE")
                    .bind(user)
                    .execute(&mut *tx)
                    .await?;
                let count: i64 = sqlx::query_scalar(
                    "SELECT COUNT(*) FROM game_saves WHERE user_id=$1 AND game_id=$2 AND kind=$3",
                )
                .bind(user)
                .bind(game)
                .bind(&kind)
                .fetch_one(&mut *tx)
                .await?;
                if count >= SLOTS {
                    return Err(AppError::conflict("每类最多保存 32 条数据"));
                }
                let created = sqlx::query(
                    "INSERT INTO game_saves (user_id,game_id,kind,slot,data,version)
                     VALUES ($1,$2,$3,$4,$5::json,$6) ON CONFLICT DO NOTHING",
                )
                .bind(user)
                .bind(game)
                .bind(&kind)
                .bind(slot)
                .bind(payload)
                .bind(next)
                .execute(&mut *tx)
                .await?;
                if created.rows_affected() == 0 {
                    return Err(conflict());
                }
            }
            json!({ "version": next })
        }
        Operation::Delete { version, .. } => {
            let removed = sqlx::query(
                "DELETE FROM game_saves WHERE user_id=$1 AND game_id=$2 AND kind=$3 AND slot=$4 AND version=$5"
            ).bind(user).bind(game).bind(&kind).bind(slot).bind(version).execute(&mut *tx).await?;
            if removed.rows_affected() == 0 {
                return Err(conflict());
            }
            Value::Null
        }
    };
    tx.commit().await?;
    Ok(private(result))
}

#[derive(Deserialize)]
pub struct HistoryQuery {
    offset: Option<u32>,
}

#[derive(Serialize, FromRow)]
struct HistoryItem {
    game_id: Uuid,
    title: String,
    slug: String,
    plays: i64,
    last_played_at: DateTime<Utc>,
}

#[handler]
pub async fn history(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    Query(query): Query<HistoryQuery>,
) -> AppResult<Response> {
    let user = require_user(state, jar).await?;
    let mut items = sqlx::query_as::<_, HistoryItem>(
        "SELECT h.game_id, g.slug, g.title, h.plays, h.last_played_at
         FROM play_history h JOIN games g ON g.id=h.game_id
         WHERE h.user_id=$1 AND g.status='published'
         ORDER BY h.last_played_at DESC, h.game_id LIMIT $2 OFFSET $3",
    )
    .bind(user.id)
    .bind(PAGE_SIZE + 1)
    .bind(i64::from(query.offset.unwrap_or_default()))
    .fetch_all(&state.db)
    .await?;
    let more = items.len() > PAGE_SIZE as usize;
    items.truncate(PAGE_SIZE as usize);
    Ok(private(json!({"items": items, "has_more": more})))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{auth, games, github_games::GithubGames, runtime::Tickets, state::AppConfig};
    use poem::{
        Endpoint, EndpointExt, Route, get, http::Method, middleware::CookieJarManager, post,
    };
    use std::sync::Arc;

    #[test]
    fn rejects_invalid_slot_names() {
        for slot in ["", " ", " test", "a\nb", &"关".repeat(65)] {
            assert!(
                Operation::Load {
                    slot: slot.to_owned()
                }
                .slot()
                .is_err()
            );
        }
        assert!(
            Operation::Load {
                slot: "第一关".into()
            }
            .slot()
            .is_ok()
        );
    }

    async fn body(response: Response) -> Value {
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            response.header(header::CACHE_CONTROL),
            Some("private, no-store")
        );
        response.into_body().into_json().await.unwrap()
    }

    #[sqlx::test(migrations = "./migrations")]
    #[ignore = "requires a local PostgreSQL DATABASE_URL"]
    async fn isolated_slots_conflicts_and_history(db: sqlx::PgPool) {
        let tmp = tempfile::tempdir().unwrap();
        let state = AppState {
            db: db.clone(),
            http: reqwest::Client::new(),
            github_games: Arc::new(GithubGames::new().unwrap()),
            cfg: Arc::new(AppConfig {
                data_dir: tmp.path().to_owned(),
                frontend_dir: tmp.path().join("frontend"),
                docs_dir: tmp.path().join("docs"),
                cookie_secure: false,
            }),
        };
        let ids = [Uuid::new_v4(), Uuid::new_v4()];
        let mut cookies = vec![];
        for id in ids {
            sqlx::query(
                "INSERT INTO users(id,username,display_name,password_hash) VALUES($1,$2,$2,'')",
            )
            .bind(id)
            .bind(id.to_string())
            .execute(&db)
            .await
            .unwrap();
            let cookie = auth::new_session(&state, &db, id).await.unwrap();
            cookies.push(format!("{}={}", cookie.name(), cookie.value_str()));
        }
        let game = Uuid::new_v4();
        let other = Uuid::new_v4();
        for (id, slug) in [(game, "demo"), (other, "other")] {
            sqlx::query("INSERT INTO games(id,bundle_id,author_id,slug,title,kind) VALUES($1,$1,$2,$3,$3,'single_html')")
                .bind(id).bind(ids[1]).bind(slug).execute(&db).await.unwrap();
        }
        let app = Route::new()
            .at("/data/:id", post(data))
            .at("/history", get(history))
            .at("/play/:slug", post(games::record_play))
            .with(CookieJarManager::new())
            .data(state)
            .data(Arc::new(Tickets::default()));
        let send = |player: usize, game: Uuid, payload: Value| {
            app.get_response(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/data/{game}").parse().unwrap())
                    .header("content-type", "application/json")
                    .header("cookie", &cookies[player])
                    .header("x-games-hub-player", ids[player].to_string())
                    .body(payload.to_string()),
            )
        };
        let create = json!({"kind":"save","action":"save","slot":"测试","data":{"level":2}});
        let load = json!({"kind":"save","action":"load","slot":"测试"});
        let first = body(send(0, game, create.clone()).await).await;
        assert_eq!(
            send(0, game, create.clone()).await.status(),
            StatusCode::CONFLICT
        );
        assert_eq!(
            body(send(0, game, load.clone()).await).await["data"],
            create["data"]
        );
        assert!(body(send(1, game, load.clone()).await).await.is_null());
        assert!(body(send(0, other, load.clone()).await).await.is_null());
        let custom = json!({"kind":"custom","action":"save","slot":"测试","data":[true,null]});
        body(send(0, game, custom).await).await;
        let update = json!({"kind":"save","action":"save","slot":"测试","data":3,"version":first["version"]});
        let second = body(send(0, game, update.clone()).await).await;
        assert_eq!(send(0, game, update).await.status(), StatusCode::CONFLICT);
        let remove = |version: &Value| json!({"kind":"save","action":"delete","slot":"测试","version":version});
        assert_eq!(
            send(0, game, remove(&first["version"])).await.status(),
            StatusCode::CONFLICT
        );
        body(send(0, game, remove(&second["version"])).await).await;
        assert!(body(send(0, game, load.clone()).await).await.is_null());
        let list = json!({"kind":"custom","action":"list"});
        assert_eq!(body(send(0, game, list).await).await[0]["slot"], "测试");
        let too_large =
            json!({"kind":"custom","action":"save","slot":"x","data":"x".repeat(MAX_BYTES)});
        assert_eq!(
            send(0, game, too_large).await.status(),
            StatusCode::PAYLOAD_TOO_LARGE
        );

        for cookie in ["", &cookies[0], &cookies[0]] {
            let res = app
                .get_response(
                    Request::builder()
                        .method(Method::POST)
                        .uri("/play/demo".parse().unwrap())
                        .header("cookie", cookie)
                        .header("x-games-hub-runtime", "test")
                        .finish(),
                )
                .await;
            assert_eq!(res.status(), StatusCode::OK);
        }
        let recent = |cookie: &str| {
            app.get_response(
                Request::builder()
                    .uri("/history".parse().unwrap())
                    .header("cookie", cookie)
                    .finish(),
            )
        };
        assert_eq!(recent("").await.status(), StatusCode::UNAUTHORIZED);
        assert_eq!(
            body(recent(&cookies[0]).await).await["items"][0]["plays"],
            2
        );
        assert_eq!(body(recent(&cookies[1]).await).await["items"], json!([]));
        sqlx::query("UPDATE games SET status='draft' WHERE id=$1")
            .bind(game)
            .execute(&db)
            .await
            .unwrap();
        assert_eq!(send(0, game, load).await.status(), StatusCode::NOT_FOUND);
        assert_eq!(body(recent(&cookies[0]).await).await["items"], json!([]));
    }
}
