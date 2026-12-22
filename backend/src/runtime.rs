use std::{
    collections::HashMap,
    sync::Arc,
    time::{Duration, Instant},
};

use chrono::{DateTime, Utc};
use poem::{
    IntoResponse, Request, Response, handler,
    http::{StatusCode, header},
    web::{Data, Json, Path, cookie::CookieJar},
};
use serde::{Deserialize, Serialize};
use tokio::sync::Mutex;
use uuid::Uuid;

use crate::{
    auth::require_user,
    error::{AppError, AppResult},
    state::AppState,
};

pub const MAX_BYTES: usize = 8192;
const LIMIT: usize = 20;
const TTL: Duration = Duration::from_secs(3600);

struct Ticket {
    game: Uuid,
    bundle: Uuid,
    issued: Instant,
    remaining: usize,
}

// Only the host page receives a ticket. The sandbox cannot select a game or write directly.
#[derive(Default)]
pub struct Tickets(Mutex<HashMap<Uuid, Ticket>>);

impl Tickets {
    pub async fn issue(&self, game: Uuid, bundle: Uuid) -> Option<Uuid> {
        let mut tickets = self.0.lock().await;
        if tickets.len() >= 4096 {
            tickets.retain(|_, ticket| ticket.issued.elapsed() < TTL && ticket.remaining > 0);
            if tickets.len() >= 4096 {
                return None;
            }
        }
        let id = Uuid::new_v4();
        tickets.insert(
            id,
            Ticket {
                game,
                bundle,
                issued: Instant::now(),
                remaining: LIMIT,
            },
        );
        Some(id)
    }

    async fn consume(&self, id: Uuid, count: usize) -> AppResult<(Uuid, Uuid)> {
        let mut tickets = self.0.lock().await;
        let ticket = tickets
            .get_mut(&id)
            .filter(|t| t.issued.elapsed() < TTL && count <= t.remaining)
            .ok_or_else(|| AppError::forbidden("试玩日志票据无效或已用完"))?;
        ticket.remaining -= count;
        Ok((ticket.game, ticket.bundle))
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Event {
    kind: String,
    exception: Option<String>,
    file: Option<String>,
    line: Option<u32>,
    column: Option<u32>,
}

impl Event {
    // Do not accept free-form messages, URLs, player identifiers or stack traces.
    fn describe(&self) -> AppResult<(&'static str, String)> {
        let (level, label) = match self.kind.as_str() {
            "started" => ("info", "游戏脚本开始加载"),
            "locked" => ("info", "鼠标已锁定"),
            "unlocked" => ("info", "鼠标已释放"),
            "movement_spike" => ("warn", "已过滤鼠标位移跳变"),
            "lock_failed" => ("warn", "浏览器未能锁定鼠标"),
            "console_warn" => ("warn", "游戏调用了 console.warn"),
            "console_error" => ("error", "游戏调用了 console.error"),
            "script_error" => ("error", "未捕获的脚本异常"),
            "resource_error" => ("error", "资源加载失败"),
            "rejection" => ("error", "未处理的 Promise 拒绝"),
            _ => return Err(AppError::bad_request("未知日志事件")),
        };
        let mut message = label.to_owned();
        if let Some(name) = self.exception.as_deref() {
            if !matches!(
                name,
                "TypeError"
                    | "RangeError"
                    | "ReferenceError"
                    | "SyntaxError"
                    | "URIError"
                    | "EvalError"
                    | "AggregateError"
                    | "Error"
            ) {
                return Err(AppError::bad_request("未知异常类型"));
            }
            message.push_str(&format!(" · {name}"));
        }
        if let Some(file) = self.file.as_deref() {
            if file.len() > 86
                || !file
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
                || !matches!(
                    file.rsplit_once('.')
                        .map(|(_, ext)| ext.to_ascii_lowercase())
                        .as_deref(),
                    Some("js" | "mjs" | "html" | "htm" | "wasm")
                )
            {
                return Err(AppError::bad_request("无效脚本文件名"));
            }
            message.push_str(&format!(" · {file}"));
        }
        if let Some(line) = self.line.filter(|&n| n > 0) {
            message.push_str(&format!(" 第 {line} 行"));
            if let Some(column) = self.column.filter(|&n| n > 0) {
                message.push_str(&format!(" 第 {column} 列"));
            }
        }
        Ok((level, message))
    }
}

#[handler]
pub async fn report(
    Data(state): Data<&AppState>,
    Data(tickets): Data<&Arc<Tickets>>,
    req: &Request,
    Json(events): Json<Vec<Event>>,
) -> AppResult<StatusCode> {
    let ticket = req
        .header("x-games-hub-runtime")
        .and_then(|s| Uuid::parse_str(s).ok())
        .ok_or_else(|| AppError::forbidden("缺少试玩日志票据"))?;
    if events.is_empty() || events.len() > LIMIT {
        return Err(AppError::bad_request("无效日志数量"));
    }
    let messages = events
        .iter()
        .map(Event::describe)
        .collect::<AppResult<Vec<_>>>()?;
    let (game, bundle) = tickets.consume(ticket, messages.len()).await?;
    let mut tx = state.db.begin().await?;
    // Serialize each game's insert and trim, including concurrent anonymous plays.
    sqlx::query(
        "SELECT id FROM games WHERE id=$1 AND bundle_id=$2 AND status='published' FOR UPDATE",
    )
    .bind(game)
    .bind(bundle)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::not_found("试玩版本已失效"))?;
    let mut query =
        sqlx::QueryBuilder::new("INSERT INTO game_runtime_logs (game_id,bundle_id,level,message) ");
    query.push_values(messages, |mut row, (level, message)| {
        row.push_bind(game)
            .push_bind(bundle)
            .push_bind(level)
            .push_bind(message);
    });
    query.build().execute(&mut *tx).await?;
    sqlx::query(
        "DELETE FROM game_runtime_logs WHERE id IN
        (SELECT id FROM game_runtime_logs WHERE game_id=$1 ORDER BY id DESC OFFSET $2)",
    )
    .bind(game)
    .bind(LIMIT as i64)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(sqlx::FromRow, Serialize)]
struct Entry {
    level: String,
    message: String,
    bundle_id: Uuid,
    created_at: DateTime<Utc>,
}

#[handler]
pub async fn recent(
    Data(state): Data<&AppState>,
    Path(game): Path<Uuid>,
    jar: &CookieJar,
) -> AppResult<Response> {
    let user = require_user(state, jar).await?;
    sqlx::query("SELECT id FROM games WHERE id=$1 AND author_id=$2")
        .bind(game)
        .bind(user.id)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| AppError::not_found("作品不存在"))?;
    let entries = sqlx::query_as::<_, Entry>(
        "SELECT level,message,bundle_id,l.created_at
        FROM game_runtime_logs l WHERE game_id=$1 ORDER BY id DESC LIMIT $2",
    )
    .bind(game)
    .bind(LIMIT as i64)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(entries)
        .with_header(header::CACHE_CONTROL, "private, no-store")
        .into_response())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{auth, games, github_games::GithubGames, state::AppConfig};
    use poem::{
        Endpoint, EndpointExt, Route, get, http::Method, middleware::CookieJarManager, post,
    };
    use serde_json::{Value, json};

    #[test]
    fn only_accept_structured_diagnostics() {
        for input in [
            json!({"kind":"script_error", "exception":"private text"}),
            json!({"kind":"console_error", "message":"private text"}),
            json!({"kind":"resource_error", "file":"a.js?token=test"}),
            json!({"kind":"resource_error", "file":"../private.js"}),
            json!({"kind":"other"}),
        ] {
            if let Ok(event) = serde_json::from_value::<Event>(input) {
                assert!(event.describe().is_err());
            }
        }
        let event: Event = serde_json::from_value(json!({"kind":"script_error","file":"game.js","line":4,"column":5,"exception":"TypeError"})).unwrap();
        let (level, message) = event.describe().unwrap();
        assert_eq!(level, "error");
        assert_eq!(
            message,
            "未捕获的脚本异常 · TypeError · game.js 第 4 行 第 5 列"
        );
    }

    #[tokio::test]
    async fn play_tickets_are_scoped_expiring_and_bounded() {
        let tickets = Tickets::default();
        let game = Uuid::new_v4();
        let bundle = Uuid::new_v4();
        let id = tickets.issue(game, bundle).await.unwrap();
        assert!(tickets.consume(Uuid::new_v4(), 1).await.is_err());
        assert_eq!(
            tickets.consume(id, LIMIT - 1).await.unwrap(),
            (game, bundle)
        );
        assert!(tickets.consume(id, 2).await.is_err());
        tickets.0.lock().await.get_mut(&id).unwrap().issued -= TTL;
        assert!(tickets.consume(id, 1).await.is_err());
    }

    #[sqlx::test(migrations = "./migrations")]
    #[ignore = "requires a local PostgreSQL DATABASE_URL"]
    async fn only_owner_can_read_latest_events_from_valid_plays(db: sqlx::PgPool) {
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
        let author = Uuid::new_v4();
        let game = Uuid::new_v4();
        let mut cookies = Vec::new();
        for (id, name) in [(author, "creator"), (Uuid::new_v4(), "player")] {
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
            .at("/play/:slug", post(games::record_play))
            .at("/report", post(report))
            .at("/logs/:id", get(recent))
            .with(CookieJarManager::new())
            .data(state)
            .data(Arc::new(Tickets::default()));
        let play = |bundle: Uuid| {
            app.get_response(
                Request::builder()
                    .method(Method::POST)
                    .uri("/play/demo".parse().unwrap())
                    .header(
                        "x-games-hub-runtime",
                        format!("{}{bundle}", games::RUNTIME_PREFIX),
                    )
                    .finish(),
            )
        };
        let send = |ticket: &str, body: Value| {
            app.get_response(
                Request::builder()
                    .method(Method::POST)
                    .uri("/report".parse().unwrap())
                    .header("x-games-hub-runtime", ticket)
                    .header("content-type", "application/json")
                    .body(body.to_string()),
            )
        };
        let read = |cookie: &str| {
            app.get_response(
                Request::builder()
                    .uri(format!("/logs/{game}").parse().unwrap())
                    .header("cookie", cookie)
                    .finish(),
            )
        };
        assert!(
            play(Uuid::new_v4())
                .await
                .into_body()
                .into_json::<Value>()
                .await
                .unwrap()["runtime_ticket"]
                .is_null()
        );
        let mut last = String::new();
        for n in 1..=2 {
            let result = play(game)
                .await
                .into_body()
                .into_json::<Value>()
                .await
                .unwrap();
            last = result["runtime_ticket"].as_str().unwrap().to_owned();
            let events = vec![json!({"kind":"script_error","line":n}); 13];
            assert_eq!(
                send(&last, json!(events)).await.status(),
                StatusCode::NO_CONTENT
            );
            assert_eq!(
                send(&last, json!(events)).await.status(),
                StatusCode::FORBIDDEN
            );
        }
        assert_eq!(read("").await.status(), StatusCode::UNAUTHORIZED);
        assert_eq!(read(&cookies[1]).await.status(), StatusCode::NOT_FOUND);
        let response = read(&cookies[0]).await;
        assert_eq!(
            response.header(header::CACHE_CONTROL),
            Some("private, no-store")
        );
        let logs = response
            .into_body()
            .into_json::<Vec<Value>>()
            .await
            .unwrap();
        assert_eq!(logs.len(), LIMIT);
        assert!(logs[0]["message"].as_str().unwrap().contains("第 2 行"));
        assert!(logs[13]["message"].as_str().unwrap().contains("第 1 行"));
        let count: i64 = sqlx::query_scalar("SELECT count(*) FROM game_runtime_logs")
            .fetch_one(&db)
            .await
            .unwrap();
        assert_eq!(count, LIMIT as i64);
        sqlx::query("UPDATE games SET bundle_id=$1 WHERE id=$2")
            .bind(Uuid::new_v4())
            .bind(game)
            .execute(&db)
            .await
            .unwrap();
        assert_eq!(
            send(&last, json!([{"kind":"locked"}])).await.status(),
            StatusCode::NOT_FOUND
        );
    }
}
