//! Public snapshots are kept separate so private saves and their later edits
//! can never become visible to another player by changing a visibility flag.

use chrono::{DateTime, Utc};
use poem::http::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{FromRow, PgConnection};
use uuid::Uuid;

use crate::{
    error::{AppError, AppResult},
    multiplayer::Multiplayer,
};

pub(super) const MAX_REPLAY_BYTES: usize = 1024 * 1024;
const MAX_DEPTH: usize = 16;
const PAGE_SIZE: usize = 50;
const MAX_RECEIPTS: i64 = 20;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Category {
    Deck,
    Replay,
}

impl Category {
    fn name(self) -> &'static str {
        match self {
            Self::Deck => "deck",
            Self::Replay => "replay",
        }
    }

    fn limit(self) -> i64 {
        match self {
            Self::Deck => 20,
            Self::Replay => 5,
        }
    }

    fn max_bytes(self) -> usize {
        match self {
            Self::Deck => 128 * 1024,
            Self::Replay => MAX_REPLAY_BYTES,
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
pub(super) enum Command {
    List {
        category: Category,
        #[serde(default)]
        offset: u32,
    },
    Load {
        category: Category,
        id: Uuid,
    },
    Remember {
        category: Category,
        #[serde(rename = "playerId")]
        player_id: Uuid,
    },
    Publish {
        category: Category,
        title: String,
        data: Value,
        #[serde(rename = "playerId")]
        player_id: Option<Uuid>,
    },
    Delete {
        category: Category,
        id: Uuid,
    },
}

#[derive(FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct Item {
    id: Uuid,
    title: String,
    mine: bool,
    created_at: DateTime<Utc>,
}

#[derive(FromRow, Serialize)]
struct Detail {
    #[sqlx(flatten)]
    item: Item,
    data: Value,
}

fn valid_shape(data: &Value, depth: usize) -> bool {
    match data {
        Value::Array(a) => depth < MAX_DEPTH && a.iter().all(|v| valid_shape(v, depth + 1)),
        Value::Object(map) => {
            depth < MAX_DEPTH
                && map.iter().all(|(key, value)| {
                    !matches!(
                        key.as_str(),
                        "__proto__"
                            | "constructor"
                            | "prototype"
                            | "playerId"
                            | "userId"
                            | "player_id"
                            | "user_id"
                    ) && valid_shape(value, depth + 1)
                })
        }
        _ => true,
    }
}

fn validate(category: Category, title: &str, data: &Value) -> AppResult<String> {
    if title.trim().is_empty()
        || title.trim().chars().count() > 60
        || title.chars().any(|c| {
            c.is_control()
                || matches!(
                    c,
                    '\u{061c}' | '\u{200e}' | '\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}'
                )
        })
    {
        return Err(AppError::bad_request("标题须为 1 到 60 字的单行文本"));
    }
    if !data.is_object() || !valid_shape(data, 0) {
        return Err(AppError::bad_request(
            "内容应为至多 16 层且不含保留字段的 JSON 对象",
        ));
    }
    let serialized = data.to_string();
    if serialized.len() > category.max_bytes() {
        return Err(AppError::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            format!("内容不能超过 {} KiB", category.max_bytes() / 1024),
        ));
    }
    Ok(serialized)
}

async fn used(
    db: &mut PgConnection,
    game: Uuid,
    viewer: Option<Uuid>,
    category: Category,
) -> AppResult<i64> {
    let Some(user) = viewer else { return Ok(0) };
    Ok(sqlx::query_scalar(
        "SELECT COUNT(*) FROM shared_contents WHERE game_id=$1 AND user_id=$2 AND category=$3",
    )
    .bind(game)
    .bind(user)
    .bind(category.name())
    .fetch_one(db)
    .await?)
}

async fn list(
    db: &mut PgConnection,
    game: Uuid,
    viewer: Option<Uuid>,
    category: Category,
    offset: u32,
) -> AppResult<Value> {
    // List metadata without loading the large replay bodies.
    let mut items = sqlx::query_as::<_, Item>(
        "SELECT id, title, COALESCE(user_id = $2, false) AS mine, created_at
         FROM shared_contents WHERE game_id = $1 AND category = $3
         ORDER BY created_at DESC, id DESC LIMIT $4 OFFSET $5",
    )
    .bind(game)
    .bind(viewer)
    .bind(category.name())
    .bind((PAGE_SIZE + 1) as i64)
    .bind(i64::from(offset))
    .fetch_all(&mut *db)
    .await?;
    let more = items.len() > PAGE_SIZE;
    items.truncate(PAGE_SIZE);
    let used = used(db, game, viewer, category).await?;
    Ok(json!({"items": items, "more": more, "used": used, "limit": category.limit()}))
}

// Called inside the player-data transaction to serialize concurrent quota checks.
async fn lock_account(db: &mut PgConnection, user: Uuid) -> AppResult<()> {
    sqlx::query("SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE")
        .bind(user)
        .execute(db)
        .await?;
    Ok(())
}

async fn remember(db: &mut PgConnection, game: Uuid, user: Uuid, player: Uuid) -> AppResult<()> {
    lock_account(db, user).await?;
    // A retry must not promote an older receipt or evict another one.
    let inserted = sqlx::query(
        "INSERT INTO replay_participation (game_id, user_id, player_id)
         VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
    )
    .bind(game)
    .bind(user)
    .bind(player)
    .execute(&mut *db)
    .await?;
    if inserted.rows_affected() > 0 {
        sqlx::query(
            "DELETE FROM replay_participation
             WHERE game_id = $1 AND user_id = $2 AND player_id IN (
                 SELECT player_id FROM replay_participation
                 WHERE game_id = $1 AND user_id = $2 ORDER BY sequence_no DESC OFFSET $3
             )",
        )
        .bind(game)
        .bind(user)
        .bind(MAX_RECEIPTS)
        .execute(db)
        .await?;
    }
    Ok(())
}

async fn remembered(
    db: &mut PgConnection,
    game: Uuid,
    user: Uuid,
    player: Uuid,
) -> AppResult<bool> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM replay_participation
         WHERE game_id = $1 AND user_id = $2 AND player_id = $3)",
    )
    .bind(game)
    .bind(user)
    .bind(player)
    .fetch_one(db)
    .await?)
}

async fn publish(
    db: &mut PgConnection,
    game: Uuid,
    user: Uuid,
    category: Category,
    title: &str,
    data: &Value,
) -> AppResult<Value> {
    let serialized = validate(category, title, data)?;
    let hash = Sha256::digest(serialized.as_bytes());
    lock_account(db, user).await?;
    if used(db, game, Some(user), category).await? >= category.limit() {
        return Err(AppError::conflict(format!(
            "已达到 {} 个的公开上限，请先撤下已有内容",
            category.limit()
        )));
    }
    let item = sqlx::query_as::<_, Item>(
        "INSERT INTO shared_contents (id, game_id, user_id, category, title, data, content_hash)
         VALUES ($1, $2, $3, $4, $5, $6::text::json, $7) ON CONFLICT DO NOTHING
         RETURNING id, title, true AS mine, created_at",
    )
    .bind(Uuid::new_v4())
    .bind(game)
    .bind(user)
    .bind(category.name())
    .bind(title.trim())
    .bind(serialized)
    .bind(&hash[..])
    .fetch_optional(db)
    .await?
    .ok_or_else(|| AppError::conflict("已发布过相同内容"))?;
    Ok(json!({"item": item}))
}

impl Command {
    pub(super) fn read_only(&self) -> bool {
        matches!(self, Self::List { .. } | Self::Load { .. })
    }

    pub(super) async fn execute(
        self,
        db: &mut PgConnection,
        multiplayer: &Multiplayer,
        game: Uuid,
        viewer: Option<Uuid>,
    ) -> AppResult<Value> {
        let actor = || viewer.ok_or_else(|| AppError::unauthorized("请先登录"));
        let missing = || AppError::not_found("内容不存在或已撤下");
        match self {
            Self::List { category, offset } => list(db, game, viewer, category, offset).await,
            Self::Load { category, id } => {
                let detail = sqlx::query_as::<_, Detail>(
                    "SELECT id, title, COALESCE(user_id = $2, false) AS mine, created_at, data
                     FROM shared_contents WHERE game_id = $1 AND category = $3 AND id = $4",
                )
                .bind(game)
                .bind(viewer)
                .bind(category.name())
                .bind(id)
                .fetch_optional(db)
                .await?
                .ok_or_else(missing)?;
                Ok(json!(detail))
            }
            Self::Remember {
                category,
                player_id,
            } => {
                let user = actor()?;
                if !matches!(category, Category::Replay) {
                    return Err(AppError::bad_request("仅回放可保留参局凭证"));
                }
                if !multiplayer.participated(player_id, game, user).await {
                    return Err(AppError::forbidden("未找到该账号的近期参局记录"));
                }
                remember(db, game, user, player_id).await?;
                Ok(json!({"remembered": true}))
            }
            Self::Publish {
                category,
                title,
                data,
                player_id,
            } => {
                let user = actor()?;
                if matches!(category, Category::Replay) {
                    let denied = || AppError::forbidden("未找到该账号的参局凭证");
                    let player = player_id.ok_or_else(denied)?;
                    if !multiplayer.participated(player, game, user).await
                        && !remembered(db, game, user, player).await?
                    {
                        return Err(denied());
                    }
                } else if player_id.is_some() {
                    return Err(AppError::bad_request("题库不需要参局凭证"));
                }
                publish(db, game, user, category, &title, &data).await
            }
            Self::Delete { category, id } => {
                let deleted = sqlx::query(
                    "DELETE FROM shared_contents WHERE game_id = $1 AND user_id = $2 AND category = $3 AND id = $4",
                )
                .bind(game)
                .bind(actor()?)
                .bind(category.name())
                .bind(id)
                .execute(db)
                .await?;
                if deleted.rows_affected() == 0 {
                    return Err(missing());
                }
                Ok(json!({"removed": true}))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::PlayerRequest;
    use super::*;

    #[test]
    fn only_explicit_public_actions_are_valid() {
        for body in [
            json!({"kind":"shared","category":"deck","action":"list","offset":-1}),
            json!({"kind":"shared","category":"save","action":"list"}),
            json!({"kind":"shared","category":"deck","action":"save","slot":"A","data":{}}),
            json!({"kind":"custom","category":"deck","action":"publish","title":"A","data":{}}),
            json!({"kind":"shared","category":"deck","action":"publish","title":"A","data":{},"userId":"fake"}),
            json!({"kind":"shared","category":"replay","action":"remember","playerId":Uuid::new_v4(),"data":{}}),
        ] {
            assert!(serde_json::from_value::<PlayerRequest>(body).is_err());
        }
    }

    #[test]
    fn limits_apply_to_compact_utf8_json() {
        for category in [Category::Deck, Category::Replay] {
            let bytes = category.max_bytes() - r#"{"x":""}"#.len();
            let data = json!({"x":"x".repeat(bytes)});
            assert_eq!(
                validate(category, &"字".repeat(60), &data).unwrap().len(),
                category.max_bytes()
            );
            let large = json!({"x":"字".repeat(bytes/3+1)});
            assert!(validate(category, "大", &large).is_err());
        }
        for title in [" ", "x\ny", "a\u{202e}b", &"字".repeat(61)] {
            assert!(validate(Category::Deck, title, &json!({})).is_err());
        }
        for data in [
            json!([]),
            json!({"players":[{"playerId":"x"}]}),
            json!({"nested":{"__proto__":{}}}),
        ] {
            assert!(validate(Category::Replay, "回放", &data).is_err());
        }
        let data = (0..MAX_DEPTH).fold(json!(0), |v, _| json!({"x":v}));
        assert!(validate(Category::Deck, "a", &data).is_ok());
        assert!(validate(Category::Deck, "a", &json!({"x":data})).is_err());
    }
}
