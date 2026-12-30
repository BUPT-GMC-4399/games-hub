use chrono::{DateTime, Utc};
use poem::{
    EndpointExt, IntoResponse, Response, Route, delete, get, handler,
    http::{StatusCode, header},
    middleware::SizeLimit,
    put,
    web::{Data, Json, Path, cookie::CookieJar},
};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, PgPool};
use uuid::Uuid;

use crate::{
    auth::{current_user_opt, require_admin, require_user},
    error::{AppError, AppResult},
    state::AppState,
};

const MAX_BYTES: usize = 128 * 1024;

pub fn add_routes(app: Route) -> Route {
    app.at(
        "/api/admin/events",
        get(admin_list).post(create.with(SizeLimit::new(MAX_BYTES))),
    )
    .at(
        "/api/admin/events/:id",
        get(admin_detail)
            .put(edit.with(SizeLimit::new(MAX_BYTES)))
            .delete(remove),
    )
    .at(
        "/api/admin/events/:id/submissions/:game_id",
        delete(moderate),
    )
    .at(
        "/api/admin/events/:id/participants/:user_id/submission",
        delete(moderate_hidden),
    )
    .at("/api/events", get(list))
    .at("/api/events/:id", get(detail))
    .at("/api/events/:id/join", put(join).delete(leave))
    .at(
        "/api/events/:id/submission",
        put(submit.with(SizeLimit::new(1024))).delete(withdraw),
    )
}

#[derive(Deserialize, Serialize, FromRow)]
struct EventInput {
    kind: String,
    title: String,
    theme: String,
    description: String,
    rules: String,
    starts_at: DateTime<Utc>,
    ends_at: DateTime<Utc>,
    published: bool,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Phase {
    Upcoming,
    Active,
    Ended,
}

impl EventInput {
    fn validate(&mut self) -> AppResult<()> {
        if !matches!(self.kind.as_str(), "game_jam" | "event") {
            return Err(AppError::bad_request("请选择有效的活动类型"));
        }
        for (value, max, label) in [
            (&mut self.title, 80, "活动名称"),
            (&mut self.theme, 120, "活动主题"),
            (&mut self.description, 5000, "活动介绍"),
            (&mut self.rules, 5000, "活动规则"),
        ] {
            *value = value.trim().to_owned();
            if value.contains('\0') || value.chars().count() > max {
                return Err(AppError::bad_request(format!(
                    "{label}不能包含空字符，且最多 {max} 字"
                )));
            }
        }
        if self.title.is_empty() {
            return Err(AppError::bad_request("请填写活动名称"));
        }
        // PostgreSQL stores timestamps at microsecond resolution.
        if self.ends_at.timestamp_micros() <= self.starts_at.timestamp_micros() {
            return Err(AppError::bad_request("结束时间必须晚于开始时间"));
        }
        Ok(())
    }

    fn phase(&self, now: DateTime<Utc>) -> Phase {
        if now < self.starts_at {
            Phase::Upcoming
        } else if now < self.ends_at {
            Phase::Active
        } else {
            Phase::Ended
        }
    }

    fn check_action(&self, action: &Action, now: DateTime<Utc>) -> AppResult<()> {
        let phase = self.phase(now);
        if phase == Phase::Ended {
            return Err(AppError::conflict("活动已结束"));
        }
        if matches!(action, Action::Submit(_) | Action::Withdraw)
            && (self.kind != "game_jam" || phase != Phase::Active)
        {
            return Err(AppError::conflict("仅进行中的 Game Jam 可以提交或撤回作品"));
        }
        Ok(())
    }
}

fn not_found() -> AppError {
    AppError::not_found("活动不存在或尚未发布")
}

#[derive(Serialize, FromRow)]
struct Event {
    id: Uuid,
    #[serde(flatten)]
    #[sqlx(flatten)]
    fields: EventInput,
    participant_count: i64,
    submission_count: i64,
    joined: bool,
    #[serde(skip)]
    my_game_id: Option<Uuid>,
}

#[derive(Serialize)]
struct Summary {
    #[serde(flatten)]
    event: Event,
    phase: Phase,
}

#[derive(Serialize, FromRow)]
struct Submission {
    game_id: Uuid,
    slug: String,
    title: String,
    category: String,
    cover_url: Option<String>,
    author_username: String,
    author_display_name: String,
}

#[derive(Serialize, FromRow)]
struct Participant {
    user_id: Uuid,
    username: String,
    display_name: String,
    joined_at: DateTime<Utc>,
    hidden_submission: bool,
}

#[derive(Serialize)]
struct Detail {
    #[serde(flatten)]
    summary: Summary,
    my_game_id: Option<Uuid>,
    submissions: Vec<Submission>,
    #[serde(skip_serializing_if = "Option::is_none")]
    participants: Option<Vec<Participant>>,
}

fn private_json(body: impl Serialize + Send) -> Response {
    Json(body)
        .with_header(header::CACHE_CONTROL, "private, no-store")
        .into_response()
}

#[handler]
pub async fn list(Data(state): Data<&AppState>, jar: &CookieJar) -> AppResult<Response> {
    read_events(state, jar, false, None).await
}

#[handler]
pub async fn detail(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    Path(id): Path<Uuid>,
) -> AppResult<Response> {
    read_events(state, jar, false, Some(id)).await
}

#[handler]
pub async fn admin_list(Data(state): Data<&AppState>, jar: &CookieJar) -> AppResult<Response> {
    read_events(state, jar, true, None).await
}

#[handler]
pub async fn admin_detail(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    Path(id): Path<Uuid>,
) -> AppResult<Response> {
    read_events(state, jar, true, Some(id)).await
}

async fn read_events(
    state: &AppState,
    jar: &CookieJar,
    admin: bool,
    id: Option<Uuid>,
) -> AppResult<Response> {
    let viewer = if admin {
        Some(require_admin(state, jar).await?.id)
    } else {
        current_user_opt(state, jar).await?.map(|u| u.id)
    };
    // Keep counts and entries in the same snapshot when a game changes visibility.
    let mut tx = state.db.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        .execute(&mut *tx)
        .await?;
    let rows = sqlx::query_as::<_, Event>(
        "SELECT e.*, mine.user_id IS NOT NULL AS joined, mine.game_id AS my_game_id,
             (SELECT COUNT(*) FROM event_participants p WHERE p.event_id = e.id) AS participant_count,
             (SELECT COUNT(*) FROM event_participants p JOIN games g ON g.id = p.game_id
              WHERE p.event_id = e.id AND g.status = 'published' AND 'normal' = ANY(g.space_tags))
               AS submission_count
         FROM events e
         LEFT JOIN event_participants mine ON mine.event_id = e.id AND mine.user_id = $1
         WHERE ($2 OR e.published) AND ($3::uuid IS NULL OR e.id = $3)
         ORDER BY CASE WHEN e.ends_at <= NOW() THEN 2 WHEN e.starts_at > NOW() THEN 1 ELSE 0 END,
                  CASE WHEN e.ends_at > NOW() THEN e.starts_at END, e.ends_at DESC, e.id",
    )
    .bind(viewer)
    .bind(admin)
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    let now = Utc::now();
    let mut summaries = rows.into_iter().map(|event| Summary {
        phase: event.fields.phase(now),
        event,
    });
    let Some(id) = id else {
        tx.commit().await?;
        return Ok(private_json(summaries.collect::<Vec<_>>()));
    };
    let summary = summaries.next().ok_or_else(not_found)?;
    let submissions = sqlx::query_as::<_, Submission>(
        "SELECT g.id AS game_id, g.slug, g.title, g.category, '/covers/' || g.cover_file AS cover_url,
                u.username AS author_username, u.display_name AS author_display_name
         FROM event_participants p JOIN games g ON g.id = p.game_id
         JOIN users u ON u.id = g.author_id
         WHERE p.event_id = $1 AND g.status = 'published' AND 'normal' = ANY(g.space_tags)
         ORDER BY p.joined_at, p.user_id",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    let participants = if admin {
        Some(
            sqlx::query_as::<_, Participant>(
                "SELECT p.user_id, u.username, u.display_name, p.joined_at,
                        p.game_id IS NOT NULL AND g.id IS NULL AS hidden_submission
                 FROM event_participants p JOIN users u ON u.id = p.user_id
                 LEFT JOIN games g ON g.id = p.game_id AND g.status = 'published'
                                    AND 'normal' = ANY(g.space_tags)
                 WHERE p.event_id = $1 ORDER BY p.joined_at, p.user_id",
            )
            .bind(id)
            .fetch_all(&mut *tx)
            .await?,
        )
    } else {
        None
    };
    tx.commit().await?;
    Ok(private_json(Detail {
        my_game_id: summary.event.my_game_id,
        summary,
        submissions,
        participants,
    }))
}

#[derive(Serialize)]
struct Saved {
    id: Uuid,
}

#[handler]
pub async fn create(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    Json(input): Json<EventInput>,
) -> AppResult<Json<Saved>> {
    require_admin(state, jar).await?;
    save(&state.db, None, input).await
}

#[handler]
pub async fn edit(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    Path(id): Path<Uuid>,
    Json(input): Json<EventInput>,
) -> AppResult<Json<Saved>> {
    require_admin(state, jar).await?;
    save(&state.db, Some(id), input).await
}

async fn save(db: &PgPool, target: Option<Uuid>, mut input: EventInput) -> AppResult<Json<Saved>> {
    input.validate()?;
    let mut tx = db.begin().await?;
    let statement = if let Some(id) = target {
        sqlx::query("SELECT id FROM events WHERE id = $1 FOR UPDATE")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(not_found)?;
        // Hidden games are still linked and their owners must be able to withdraw them.
        let has_entries = sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS (SELECT 1 FROM event_participants WHERE event_id = $1 AND game_id IS NOT NULL)",
        )
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
        if has_entries && input.kind == "event" {
            return Err(AppError::conflict("活动已有投稿，无法改为普通活动"));
        }
        if has_entries && input.starts_at > Utc::now() {
            return Err(AppError::conflict("活动已有投稿，无法将开始时间推迟到未来"));
        }
        "UPDATE events SET kind = $2, title = $3, theme = $4, description = $5,
                rules = $6, starts_at = $7, ends_at = $8, published = $9
         WHERE id = $1"
    } else {
        "INSERT INTO events (id, kind, title, theme, description, rules, starts_at, ends_at, published)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)"
    };
    let id = target.unwrap_or_else(Uuid::new_v4);
    sqlx::query(statement)
        .bind(id)
        .bind(input.kind)
        .bind(input.title)
        .bind(input.theme)
        .bind(input.description)
        .bind(input.rules)
        .bind(input.starts_at)
        .bind(input.ends_at)
        .bind(input.published)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(Saved { id }))
}

#[handler]
pub async fn remove(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    require_admin(state, jar).await?;
    let deleted = sqlx::query("DELETE FROM events WHERE id = $1")
        .bind(id)
        .execute(&state.db)
        .await?;
    if deleted.rows_affected() == 0 {
        return Err(not_found());
    }
    Ok(StatusCode::NO_CONTENT)
}

#[handler]
pub async fn moderate(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    Path((id, game_id)): Path<(Uuid, Uuid)>,
) -> AppResult<StatusCode> {
    remove_entry(state, jar, id, Some(game_id), None).await
}

#[handler]
pub async fn moderate_hidden(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    Path((id, user_id)): Path<(Uuid, Uuid)>,
) -> AppResult<StatusCode> {
    remove_entry(state, jar, id, None, Some(user_id)).await
}

async fn remove_entry(
    state: &AppState,
    jar: &CookieJar,
    id: Uuid,
    public_game: Option<Uuid>,
    hidden_owner: Option<Uuid>,
) -> AppResult<StatusCode> {
    require_admin(state, jar).await?;
    // Address private entries by participant only. Reject stale actions if visibility changed.
    let removed = sqlx::query(
        "UPDATE event_participants p SET game_id = NULL FROM games g
         WHERE p.event_id = $1 AND p.game_id = g.id
           AND CASE WHEN g.status = 'published' AND 'normal' = ANY(g.space_tags)
                    THEN p.game_id = $2 ELSE p.user_id = $3 END",
    )
    .bind(id)
    .bind(public_game)
    .bind(hidden_owner)
    .execute(&state.db)
    .await?;
    if removed.rows_affected() == 0 {
        return Err(AppError::not_found("投稿不存在"));
    }
    Ok(StatusCode::NO_CONTENT)
}

enum Action {
    Join,
    Leave,
    Submit(Uuid),
    Withdraw,
}

#[handler]
pub async fn join(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    participate(state, jar, id, Action::Join).await
}

#[handler]
pub async fn leave(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    participate(state, jar, id, Action::Leave).await
}

#[derive(Deserialize)]
struct Entry {
    game_id: Uuid,
}

#[handler]
pub async fn submit(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    Path(id): Path<Uuid>,
    Json(entry): Json<Entry>,
) -> AppResult<StatusCode> {
    participate(state, jar, id, Action::Submit(entry.game_id)).await
}

#[handler]
pub async fn withdraw(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    participate(state, jar, id, Action::Withdraw).await
}

async fn participate(
    state: &AppState,
    jar: &CookieJar,
    id: Uuid,
    action: Action,
) -> AppResult<StatusCode> {
    let user = require_user(state, jar).await?;
    let mut tx = state.db.begin().await?;
    // Keep the schedule stable until commit, while other people can still sign up.
    let event = sqlx::query_as::<_, EventInput>(
        "SELECT * FROM events WHERE id = $1 AND published FOR SHARE",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(not_found)?;
    event.check_action(&action, Utc::now())?;
    match action {
        Action::Join => {
            sqlx::query(
                "INSERT INTO event_participants (event_id, user_id) VALUES ($1, $2)
                 ON CONFLICT (event_id, user_id) DO NOTHING",
            )
            .bind(id)
            .bind(user.id)
            .execute(&mut *tx)
            .await?;
        }
        Action::Leave => {
            let deleted = sqlx::query(
                "DELETE FROM event_participants WHERE event_id = $1 AND user_id = $2 AND game_id IS NULL",
            )
            .bind(id)
            .bind(user.id)
            .execute(&mut *tx)
            .await?;
            if deleted.rows_affected() == 0 {
                return Err(AppError::conflict("尚未报名或仍有投稿，请先撤回作品"));
            }
        }
        Action::Submit(_) | Action::Withdraw => {
            let game_id = if let Action::Submit(game_id) = action {
                sqlx::query(
                    "SELECT id FROM games WHERE id = $1 AND author_id = $2
                     AND status = 'published' AND 'normal' = ANY(space_tags) FOR SHARE",
                )
                .bind(game_id)
                .bind(user.id)
                .fetch_optional(&mut *tx)
                .await?
                .ok_or_else(|| AppError::bad_request("请选择自己已发布的表空间游戏"))?;
                Some(game_id)
            } else {
                None
            };
            let updated = sqlx::query(
                "UPDATE event_participants SET game_id = $3 WHERE event_id = $1 AND user_id = $2",
            )
            .bind(id)
            .bind(user.id)
            .bind(game_id)
            .execute(&mut *tx)
            .await?;
            if updated.rows_affected() == 0 {
                return Err(AppError::conflict("请先报名参加活动"));
            }
        }
    }
    // A game edit or another request for the same registration can have held a row lock.
    event.check_action(&action, Utc::now())?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Duration;

    fn jam() -> EventInput {
        let starts_at = DateTime::from_timestamp(1_800_000_000, 0).unwrap();
        EventInput {
            kind: "game_jam".into(),
            title: "  一键开局  ".into(),
            theme: String::new(),
            description: String::new(),
            rules: String::new(),
            starts_at,
            ends_at: starts_at + Duration::hours(48),
            published: true,
        }
    }

    #[test]
    fn validates_metadata_and_database_precision() {
        let mut event = jam();
        event.validate().unwrap();
        assert_eq!(event.title, "一键开局");
        event.title = "  ".into();
        assert!(event.validate().is_err());
        event.title = "游".repeat(80);
        event.validate().unwrap();
        event.title.push('戏');
        assert!(event.validate().is_err());
        event = jam();
        event.rules = "无\0效".into();
        assert!(event.validate().is_err());
        event = jam();
        event.kind = "other".into();
        assert!(event.validate().is_err());
        event = jam();
        for end in [
            event.starts_at - Duration::seconds(1),
            event.starts_at,
            event.starts_at + Duration::nanoseconds(1),
        ] {
            event.ends_at = end;
            assert!(event.validate().is_err());
        }
    }

    #[test]
    fn registration_precedes_start_and_submission_uses_half_open_interval() {
        let event = jam();
        let before = event.starts_at - Duration::seconds(1);
        for action in [Action::Join, Action::Leave] {
            event.check_action(&action, before).unwrap();
            event.check_action(&action, event.starts_at).unwrap();
            assert!(event.check_action(&action, event.ends_at).is_err());
        }
        for action in [Action::Submit(Uuid::new_v4()), Action::Withdraw] {
            assert!(event.check_action(&action, before).is_err());
            event.check_action(&action, event.starts_at).unwrap();
            event
                .check_action(&action, event.ends_at - Duration::microseconds(1))
                .unwrap();
            assert!(event.check_action(&action, event.ends_at).is_err());
        }
    }

    #[test]
    fn ordinary_events_allow_registration_only() {
        let mut event = jam();
        event.kind = "event".into();
        event.validate().unwrap();
        event.check_action(&Action::Join, event.starts_at).unwrap();
        assert!(
            event
                .check_action(&Action::Submit(Uuid::new_v4()), event.starts_at)
                .is_err()
        );
        assert!(
            event
                .check_action(&Action::Withdraw, event.starts_at)
                .is_err()
        );
    }

    #[sqlx::test(migrations = "./migrations")]
    #[ignore = "requires a local PostgreSQL DATABASE_URL"]
    async fn jam_routes_enforce_visibility_and_participation(db: PgPool) {
        use crate::{auth, github_games::GithubGames, state::AppConfig};
        use poem::{Endpoint, Request, http::Method, middleware::CookieJarManager};
        use serde_json::{Value, json};
        use std::sync::Arc;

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
        let account = async |name: &str, is_admin: bool| {
            let user = Uuid::new_v4();
            let game = Uuid::new_v4();
            sqlx::query(
                "INSERT INTO users (id,username,display_name,password_hash,is_admin)
                         VALUES ($1,$2,$2,'',$3)",
            )
            .bind(user)
            .bind(name)
            .bind(is_admin)
            .execute(&db)
            .await
            .unwrap();
            sqlx::query(
                "INSERT INTO games (id,bundle_id,author_id,slug,title,kind)
                         VALUES ($1,$1,$2,$3,$3,'single_html')",
            )
            .bind(game)
            .bind(user)
            .bind(name)
            .execute(&db)
            .await
            .unwrap();
            let cookie = auth::new_session(&state, &db, user).await.unwrap();
            (format!("{}={}", cookie.name(), cookie.value_str()), game)
        };
        let (host, other_game) = account("host", true).await;
        let (player, game) = account("player", false).await;
        let app = add_routes(Route::new())
            .with(CookieJarManager::new())
            .data(state);
        let call = async |method: Method, path: &str, cookie: &str, data: &Value, expected: u16| {
            let body = if data.is_null() {
                String::new()
            } else {
                data.to_string()
            };
            let req = Request::builder()
                .method(method.clone())
                .uri(path.parse().unwrap())
                .header(header::COOKIE, cookie)
                .header(header::CONTENT_TYPE, "application/json")
                .header(header::CONTENT_LENGTH, body.len())
                .body(body);
            let response = app.get_response(req).await;
            assert_eq!(response.status(), expected, "{method} {path}");
            if expected == 200 {
                response.into_body().into_json::<Value>().await.unwrap()
            } else {
                Value::Null
            }
        };

        let empty = &Value::Null;
        let events = "/api/admin/events";
        let mut data = json!(jam());
        let now = Utc::now();
        data["published"] = json!(false);
        data["starts_at"] = json!(now + Duration::hours(1));
        data["ends_at"] = json!(now + Duration::hours(2));
        call(Method::POST, events, &player, &data, 403).await;
        let saved = call(Method::POST, events, &host, &data, 200).await;
        let id = saved["id"].as_str().unwrap();
        let admin = format!("{events}/{id}");
        let public = format!("/api/events/{id}");
        let registration = format!("{public}/join");
        let submission = format!("{public}/submission");
        let moderation = format!("{admin}/submissions/{game}");
        let entry = &json!({"game_id": game});

        let drafts = call(Method::GET, events, &host, empty, 200).await;
        assert_eq!(drafts[0]["id"], id);
        let visible = call(Method::GET, "/api/events", "", empty, 200).await;
        assert_eq!(visible, json!([]));
        call(Method::GET, &public, &player, empty, 404).await;
        call(Method::GET, &admin, &player, empty, 403).await;
        call(Method::PUT, &registration, &player, empty, 404).await;
        data["published"] = json!(true);
        call(Method::PUT, &admin, &host, &data, 200).await;
        call(Method::PUT, &registration, "", empty, 401).await;
        call(Method::PUT, &registration, &player, empty, 204).await;
        call(Method::PUT, &registration, &player, empty, 204).await;
        call(Method::PUT, &submission, &player, entry, 409).await;

        data["starts_at"] = json!(now - Duration::hours(2));
        call(Method::PUT, &admin, &host, &data, 200).await;
        let other = &json!({"game_id": other_game});
        call(Method::PUT, &submission, &host, other, 409).await;
        call(Method::PUT, &submission, &player, other, 400).await;
        call(Method::PUT, &submission, &player, entry, 204).await;
        call(Method::DELETE, &registration, &player, empty, 409).await;
        let view = call(Method::GET, &public, "", empty, 200).await;
        assert_eq!(view["participant_count"], 1);
        assert_eq!(view["submissions"][0]["game_id"], json!(game));
        assert!(view.get("participants").is_none());
        assert!(view["my_game_id"].is_null());
        let roster = call(Method::GET, &admin, &host, empty, 200).await;
        assert_eq!(roster["participants"][0]["username"], "player");
        assert_eq!(roster["participants"][0]["hidden_submission"], false);
        let player_id = roster["participants"][0]["user_id"].as_str().unwrap();
        let hidden_moderation = format!("{admin}/participants/{player_id}/submission");
        call(Method::DELETE, &hidden_moderation, &host, empty, 404).await;

        let mut postponed = data.clone();
        postponed["starts_at"] = json!(now + Duration::hours(1));
        call(Method::PUT, &admin, &host, &postponed, 409).await;
        call(Method::DELETE, &submission, &player, empty, 204).await;
        call(Method::PUT, &submission, &player, entry, 204).await;

        for (status, tag) in [("published", "restricted"), ("draft", "normal")] {
            sqlx::query("UPDATE games SET status=$2, space_tags=ARRAY[$3::text] WHERE id=$1")
                .bind(game)
                .bind(status)
                .bind(tag)
                .execute(&db)
                .await
                .unwrap();
            call(Method::PUT, &submission, &player, entry, 400).await;
            let hidden = call(Method::GET, &public, "", empty, 200).await;
            assert_eq!(hidden["submission_count"], 0);
            assert_eq!(hidden["submissions"], json!([]));
            let roster = call(Method::GET, &admin, &host, empty, 200).await;
            assert_eq!(roster["participants"][0]["hidden_submission"], true);
            assert!(!roster.to_string().contains(&game.to_string()));
            call(Method::DELETE, &moderation, &host, empty, 404).await;
        }
        call(Method::PUT, &admin, &host, &postponed, 409).await;
        let mut closed = data.clone();
        closed["ends_at"] = json!(now - Duration::hours(1));
        call(Method::PUT, &admin, &host, &closed, 200).await;
        closed["kind"] = json!("event");
        call(Method::PUT, &admin, &host, &closed, 409).await;
        call(Method::DELETE, &hidden_moderation, &player, empty, 403).await;
        call(Method::DELETE, &hidden_moderation, &host, empty, 204).await;
        call(Method::DELETE, &hidden_moderation, &host, empty, 404).await;
        let after = call(Method::GET, &public, &player, empty, 200).await;
        assert_eq!(after["joined"], true);
        assert!(after["my_game_id"].is_null());
        call(Method::PUT, &admin, &host, &closed, 200).await;
        call(Method::PUT, &admin, &host, &postponed, 200).await;
        call(Method::PUT, &admin, &host, &data, 200).await;
        call(Method::DELETE, &registration, &player, empty, 204).await;
        sqlx::query("UPDATE games SET status='published' WHERE id=$1")
            .bind(game)
            .execute(&db)
            .await
            .unwrap();
        call(Method::PUT, &registration, &player, empty, 204).await;
        call(Method::PUT, &submission, &player, entry, 204).await;
        data["ends_at"] = json!(now - Duration::hours(1));
        call(Method::PUT, &admin, &host, &data, 200).await;
        call(Method::PUT, &registration, &host, empty, 409).await;
        call(Method::PUT, &submission, &player, entry, 409).await;
        call(Method::DELETE, &submission, &player, empty, 409).await;
        call(Method::DELETE, &moderation, &player, empty, 403).await;
        call(Method::DELETE, &moderation, &host, empty, 204).await;
        let after = call(Method::GET, &public, &player, empty, 200).await;
        assert!(after["my_game_id"].is_null());
        assert_eq!(after["joined"], true);

        data["published"] = json!(false);
        call(Method::PUT, &admin, &host, &data, 200).await;
        call(Method::GET, &public, "", empty, 404).await;
        call(Method::DELETE, &admin, &player, empty, 403).await;
        call(Method::DELETE, &admin, &host, empty, 204).await;
        call(Method::GET, &admin, &host, empty, 404).await;
        let remaining: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM event_participants")
            .fetch_one(&db)
            .await
            .unwrap();
        assert_eq!(remaining, 0);
    }
}
