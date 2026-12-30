mod shared;

use std::sync::Arc;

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
    multiplayer::Multiplayer,
    state::AppState,
};

const MAX_BYTES: usize = 256 * 1024;
const MAX_PRIVATE_REQUEST_BYTES: usize = MAX_BYTES + 2048;
pub const MAX_REQUEST_BYTES: usize = shared::MAX_REPLAY_BYTES + 4096;
const SLOTS: i64 = 32;
const PAGE_SIZE: i64 = 10;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum PlayerRequest {
    Save(Operation),
    Custom(Operation),
    Shared(shared::Command),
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
    Data(multiplayer): Data<&Arc<Multiplayer>>,
    jar: &CookieJar,
    Path(game): Path<Uuid>,
    req: &Request,
    Json(request): Json<PlayerRequest>,
) -> AppResult<Response> {
    // SizeLimit already requires a Content-Length. Only the new shared commands
    // have a larger envelope to support replay audio.
    if !matches!(request, PlayerRequest::Shared(_))
        && req
            .header("content-length")
            .and_then(|n| n.parse::<usize>().ok())
            .is_some_and(|n| n > MAX_PRIVATE_REQUEST_BYTES)
    {
        return Err(AppError::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            "请求超过 258 KiB",
        ));
    }
    let header = req.header("x-games-hub-player");
    let viewer =
        if header.is_none() && matches!(&request, PlayerRequest::Shared(cmd) if cmd.read_only()) {
            None
        } else {
            let user = require_user(state, jar).await?.id;
            // Reject stale tabs after an account switch, and simple cross-origin forms.
            if header != Some(&user.to_string()) {
                return Err(AppError::forbidden("登录状态已变化，请刷新页面"));
            }
            Some(user)
        };
    // A v0.4.0 tab may still forward arbitrary JSON using just the account
    // header. Only a player page with the sharing dialog adds this marker.
    if matches!(
        &request,
        PlayerRequest::Shared(shared::Command::Publish { .. } | shared::Command::Delete { .. })
    ) && req.header("x-games-hub-share-confirmed") != Some("1")
    {
        return Err(AppError::forbidden("请刷新试玩页并确认公开或下架"));
    }
    let mut tx = state.db.begin().await?;
    sqlx::query("SELECT id FROM available_games WHERE id = $1 AND status = 'published' FOR SHARE")
        .bind(game)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| AppError::not_found("作品不存在"))?;

    let (kind, operation) = match request {
        PlayerRequest::Shared(command) => {
            let result = command.execute(&mut tx, multiplayer, game, viewer).await?;
            tx.commit().await?;
            return Ok(private(result));
        }
        PlayerRequest::Save(op) => ("save", op),
        PlayerRequest::Custom(op) => ("custom", op),
    };
    let user = viewer.ok_or_else(|| AppError::unauthorized("请先登录"))?;
    let slot = operation.slot()?;
    let result = match &operation {
        Operation::List => {
            let rows = sqlx::query_as::<_, Slot>(
                "SELECT slot, version, octet_length(data::text) AS bytes, updated_at
                 FROM game_saves WHERE user_id=$1 AND game_id=$2 AND kind=$3
                 ORDER BY updated_at DESC, slot",
            )
            .bind(user)
            .bind(game)
            .bind(kind)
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
            .bind(kind)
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
                .bind(kind)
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
                .bind(kind)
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
                .bind(kind)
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
            ).bind(user).bind(game).bind(kind).bind(slot).bind(version).execute(&mut *tx).await?;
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
         WHERE h.user_id=$1 AND NOT g.event_only AND g.status='published'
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
        Endpoint, EndpointExt, Route, get,
        http::Method,
        middleware::{CookieJarManager, SizeLimit},
        post,
    };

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

    struct Fixture {
        _tmp: tempfile::TempDir,
        state: AppState,
        ids: [Uuid; 3],
        cookies: Vec<String>,
        game: Uuid,
        other: Uuid,
    }

    async fn fixture(db: sqlx::PgPool) -> Fixture {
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
        let ids = std::array::from_fn(|_| Uuid::new_v4());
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
        Fixture {
            _tmp: tmp,
            state,
            ids,
            cookies,
            game,
            other,
        }
    }

    fn endpoint(state: AppState, multiplayer: Arc<Multiplayer>) -> impl Endpoint {
        Route::new()
            .at(
                "/data/:id",
                post(data).with(SizeLimit::new(MAX_REQUEST_BYTES)),
            )
            .at("/history", get(history))
            .at("/play/:slug", post(games::record_play))
            .with(CookieJarManager::new())
            .data(state)
            .data(multiplayer)
            .data(Arc::new(Tickets::default()))
    }

    impl Fixture {
        fn request(&self, player: Option<usize>, game: Uuid, payload: Value) -> Request {
            let text = payload.to_string();
            let mut builder = Request::builder()
                .method(Method::POST)
                .uri(format!("/data/{game}").parse().unwrap())
                .header("content-type", "application/json")
                .header("content-length", text.len());
            if let Some(index) = player {
                builder = builder
                    .header("cookie", &self.cookies[index])
                    .header("x-games-hub-player", self.ids[index].to_string());
            }
            if payload["kind"] == "shared"
                && matches!(payload["action"].as_str(), Some("publish" | "delete"))
            {
                builder = builder.header("x-games-hub-share-confirmed", "1");
            }
            builder.body(text)
        }
    }

    #[sqlx::test(migrations = "./migrations")]
    #[ignore = "requires a local PostgreSQL DATABASE_URL"]
    async fn isolated_slots_conflicts_and_history(db: sqlx::PgPool) {
        let f = fixture(db.clone()).await;
        let (game, other, cookies) = (f.game, f.other, &f.cookies);
        let app = endpoint(f.state.clone(), Arc::new(Multiplayer::new()));
        let send =
            |player: usize, game, payload| app.get_response(f.request(Some(player), game, payload));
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

    #[sqlx::test(migrations = "./migrations")]
    #[ignore = "requires a local PostgreSQL DATABASE_URL"]
    async fn legacy_player_cannot_publish_or_delete_shared_data(db: sqlx::PgPool) {
        let f = fixture(db).await;
        let app = endpoint(f.state.clone(), Arc::new(Multiplayer::new()));
        let legacy = |payload| {
            let mut req = f.request(Some(0), f.game, payload);
            req.headers_mut().remove("x-games-hub-share-confirmed");
            app.get_response(req)
        };
        let publish = json!({"kind":"shared","action":"publish","category":"deck","title":"A","data":{"a":1}});
        assert_eq!(
            legacy(publish.clone()).await.status(),
            StatusCode::FORBIDDEN
        );
        let saved = body(app.get_response(f.request(Some(0), f.game, publish)).await).await;
        let id = &saved["item"]["id"];
        let delete = json!({"kind":"shared","action":"delete","category":"deck","id":id});
        assert_eq!(legacy(delete).await.status(), StatusCode::FORBIDDEN);
        let load = json!({"kind":"shared","action":"load","category":"deck","id":id});
        assert_eq!(body(legacy(load).await).await["data"]["a"], 1);
    }

    #[sqlx::test(migrations = "./migrations")]
    #[ignore = "requires a local PostgreSQL DATABASE_URL"]
    async fn shared_snapshots_are_explicit_and_independent_of_private_slots(db: sqlx::PgPool) {
        let f = fixture(db.clone()).await;
        let app = endpoint(f.state.clone(), Arc::new(Multiplayer::new()));
        let send = |player, payload| app.get_response(f.request(player, f.game, payload));
        let call = |payload| send(Some(0), payload);
        let guest = |payload| send(None, payload);
        let list = json!({"kind":"shared","category":"deck","action":"list"});
        let custom = json!({"kind":"custom","action":"save","slot":"A","data":{"draft":true}});
        let publish = json!({"kind":"shared","category":"deck","action":"publish","title":"A","data":{"story":"甲"}});
        assert_eq!(
            guest(custom.clone()).await.status(),
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            guest(publish.clone()).await.status(),
            StatusCode::UNAUTHORIZED
        );
        let mut stale = f.request(Some(0), f.game, publish.clone());
        stale
            .headers_mut()
            .insert("x-games-hub-player", f.ids[1].to_string().parse().unwrap());
        assert_eq!(
            app.get_response(stale).await.status(),
            StatusCode::FORBIDDEN
        );
        let mut no_header = f.request(Some(0), f.game, publish.clone());
        no_header.headers_mut().remove("x-games-hub-player");
        assert_eq!(
            app.get_response(no_header).await.status(),
            StatusCode::FORBIDDEN
        );
        // The larger public request envelope must not relax the original private limit.
        let padded = json!({"kind":"custom","action":"list","ignored":"x".repeat(MAX_PRIVATE_REQUEST_BYTES)});
        assert_eq!(call(padded).await.status(), StatusCode::PAYLOAD_TOO_LARGE);
        let saved = body(call(custom).await).await;
        assert_eq!(body(guest(list.clone()).await).await["items"], json!([]));
        let published = body(call(publish.clone()).await).await;
        let id = &published["item"]["id"];
        assert_eq!(published["item"]["mine"], true);
        assert_eq!(call(publish.clone()).await.status(), StatusCode::CONFLICT);
        body(
            call(json!({"kind":"custom","action":"delete","slot":"A","version":saved["version"]}))
                .await,
        )
        .await;
        let load = json!({"kind":"shared","category":"deck","action":"load","id":id});
        let detail = body(guest(load.clone()).await).await;
        assert_eq!(detail["data"], publish["data"]);
        assert_eq!(detail["item"]["mine"], false);
        assert!(!detail.to_string().contains(&f.ids[0].to_string()));
        assert_eq!(
            app.get_response(f.request(None, f.other, load.clone()))
                .await
                .status(),
            StatusCode::NOT_FOUND
        );
        let delete = json!({"kind":"shared","category":"deck","action":"delete","id":id});
        assert_eq!(
            send(Some(1), delete.clone()).await.status(),
            StatusCode::NOT_FOUND
        );
        assert_eq!(call(delete).await.status(), StatusCode::OK);
        assert_eq!(guest(load).await.status(), StatusCode::NOT_FOUND);
        sqlx::query("UPDATE games SET status='draft' WHERE id=$1")
            .bind(f.game)
            .execute(&db)
            .await
            .unwrap();
        assert_eq!(guest(list).await.status(), StatusCode::NOT_FOUND);
        assert_eq!(call(publish).await.status(), StatusCode::NOT_FOUND);
    }

    #[sqlx::test(migrations = "./migrations")]
    #[ignore = "requires a local PostgreSQL DATABASE_URL"]
    async fn public_deck_pages_have_independent_owner_quotas(db: sqlx::PgPool) {
        let f = fixture(db).await;
        let app = endpoint(f.state.clone(), Arc::new(Multiplayer::new()));
        let send = |player, payload| app.get_response(f.request(player, f.game, payload));
        let deck = |n: i32| json!({"kind":"shared","category":"deck","action":"publish","title":"A","data":{"n":n}});
        let page = |offset: u32| json!({"kind":"shared","category":"deck","action":"list","offset":offset});
        for (owner, count) in [20, 20, 11].into_iter().enumerate() {
            for n in 0..count {
                body(send(Some(owner), deck(n)).await).await;
            }
        }
        assert_eq!(send(Some(0), deck(20)).await.status(), StatusCode::CONFLICT);
        let first = body(send(None, page(0)).await).await;
        assert_eq!(first["items"].as_array().unwrap().len(), 50);
        assert!(
            first["items"]
                .as_array()
                .unwrap()
                .iter()
                .all(|row| row["mine"] == false)
        );
        assert_eq!(first["used"], 0);
        assert_eq!(first["more"], true);
        let last = body(send(Some(2), page(50)).await).await;
        assert_eq!(last["items"].as_array().unwrap().len(), 1);
        assert_eq!(last["used"], 11);
        assert_eq!(last["limit"], 20);
        assert_eq!(last["more"], false);
    }

    #[sqlx::test(migrations = "./migrations")]
    #[ignore = "requires a local PostgreSQL DATABASE_URL"]
    async fn replay_participation_survives_restart_and_quota_is_atomic(db: sqlx::PgPool) {
        let f = fixture(db).await;
        let mp = Arc::new(Multiplayer::new());
        let app = endpoint(f.state.clone(), Arc::clone(&mp));
        let restarted = endpoint(f.state.clone(), Arc::new(Multiplayer::new()));
        let player = Uuid::new_v4();
        let remember =
            json!({"kind":"shared","category":"replay","action":"remember","playerId":player});
        let replay = |n: i32| json!({"kind":"shared","category":"replay","action":"publish","title":"回放","playerId":player,"data":{"round":n}});
        let call = |payload| app.get_response(f.request(Some(0), f.game, payload));
        let later = |payload| restarted.get_response(f.request(Some(0), f.game, payload));
        assert_eq!(call(remember.clone()).await.status(), StatusCode::FORBIDDEN);
        assert_eq!(call(replay(0)).await.status(), StatusCode::FORBIDDEN);
        mp.remember_player(player, f.game, f.ids[0]).await;
        let mut large = replay(0);
        large["data"]["clip"] = json!("x".repeat(720_024));
        let saved = body(call(large).await).await;
        assert_eq!(later(replay(1)).await.status(), StatusCode::FORBIDDEN);
        assert_eq!(
            body(call(remember.clone()).await).await,
            json!({"remembered":true})
        );
        for (user, game) in [(0, f.other), (1, f.game)] {
            assert_eq!(
                app.get_response(f.request(Some(user), game, remember.clone()))
                    .await
                    .status(),
                StatusCode::FORBIDDEN
            );
            assert_eq!(
                restarted
                    .get_response(f.request(Some(user), game, replay(1)))
                    .await
                    .status(),
                StatusCode::FORBIDDEN
            );
        }
        for n in 1..4 {
            body(later(replay(n)).await).await;
        }
        let (x, y) = tokio::join!(later(replay(4)), later(replay(5)));
        let mut statuses = [x.status(), y.status()];
        statuses.sort();
        assert_eq!(statuses, [StatusCode::OK, StatusCode::CONFLICT]);
        let page = body(
            later(json!({"kind":"shared","category":"replay","action":"list","offset":1})).await,
        )
        .await;
        assert_eq!(page["used"], 5);
        assert_eq!(page["limit"], 5);
        assert_eq!(page["items"].as_array().unwrap().len(), 4);
        assert!(page["items"][0].get("data").is_none());
        let remove =
            json!({"kind":"shared","category":"replay","action":"delete","id":saved["item"]["id"]});
        body(later(remove).await).await;
        body(later(replay(6)).await).await;
    }

    #[sqlx::test(migrations = "./migrations")]
    #[ignore = "requires a local PostgreSQL DATABASE_URL"]
    async fn receipt_retention_is_bounded_per_game_and_account(db: sqlx::PgPool) {
        let f = fixture(db.clone()).await;
        let mp = Arc::new(Multiplayer::new());
        let app = endpoint(f.state.clone(), Arc::clone(&mp));
        let ids: [Uuid; 22] = std::array::from_fn(|_| Uuid::new_v4());
        let record = |id| {
            app.get_response(f.request(
                Some(0),
                f.game,
                json!({"kind":"shared","category":"replay","action":"remember","playerId":id}),
            ))
        };
        for id in ids {
            mp.remember_player(id, f.game, f.ids[0]).await;
        }
        for &id in &ids[..20] {
            body(record(id).await).await;
        }
        body(record(ids[0]).await).await;
        let (a, b, c) = tokio::join!(record(ids[20]), record(ids[21]), record(ids[21]));
        for result in [a, b, c] {
            body(result).await;
        }
        let retained: Vec<Uuid> =
            sqlx::query_scalar("SELECT player_id FROM replay_participation ORDER BY sequence_no")
                .fetch_all(&db)
                .await
                .unwrap();
        assert_eq!(retained.len(), 20);
        assert_eq!(&retained[..18], &ids[2..20]);
        assert!(retained.contains(&ids[20]) && retained.contains(&ids[21]));
    }
}
