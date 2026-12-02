//! Read-only MCP tools for the public Games Hub catalogue.

use std::sync::Arc;

use poem::{Endpoint, Response, endpoint::TowerCompatExt};
use rmcp::{
    Json, ServerHandler,
    handler::server::{router::tool::ToolRouter, wrapper::Parameters},
    schemars::{self, JsonSchema},
    tool, tool_handler, tool_router,
    transport::streamable_http_server::{
        StreamableHttpServerConfig, StreamableHttpService, session::never::NeverSessionManager,
    },
};
use serde::{Deserialize, Serialize};
use sqlx::PgPool;

use crate::games::{self, GameItem, ListGamesQuery};

#[derive(Debug)]
struct GamesMcp {
    db: PgPool,
    tool_router: ToolRouter<Self>,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct SearchGames {
    /// Search title, summary, and author name.
    q: Option<String>,
    /// Filter by category, for example `puzzle` or `arcade`.
    category: Option<String>,
    /// Page size, from 1 to 60. Defaults to 24.
    limit: Option<i64>,
    /// Number of matching games to skip. Defaults to 0.
    offset: Option<i64>,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct GetGame {
    /// The game slug returned by `search_games`.
    slug: String,
}

#[derive(Debug, Serialize, JsonSchema)]
struct PublishedGame {
    slug: String,
    title: String,
    summary: String,
    category: String,
    tags: Vec<String>,
    author_username: String,
    play_count: i64,
    like_count: i64,
    /// Path relative to the MCP server's origin, for opening the sandboxed play page.
    play_page: String,
}

impl From<GameItem> for PublishedGame {
    fn from(game: GameItem) -> Self {
        Self {
            play_page: format!("/play/{}", game.slug),
            slug: game.slug,
            title: game.title,
            summary: game.summary,
            category: game.category,
            tags: game.tags,
            author_username: game.author_username,
            play_count: game.play_count,
            like_count: game.like_count,
        }
    }
}

#[derive(Debug, Serialize, JsonSchema)]
struct SearchResults {
    items: Vec<PublishedGame>,
    total: i64,
}

#[derive(Debug, Serialize, JsonSchema)]
struct GameDetails {
    #[serde(flatten)]
    game: PublishedGame,
    description: String,
}

#[tool_router]
impl GamesMcp {
    #[tool(annotations(read_only_hint = true))]
    /// Search the public Games Hub catalogue for published games.
    async fn search_games(
        &self,
        Parameters(args): Parameters<SearchGames>,
    ) -> Result<Json<SearchResults>, String> {
        let query = ListGamesQuery {
            q: args.q,
            category: args.category,
            limit: args.limit,
            offset: args.offset,
            ..Default::default()
        };
        let results = games::query_games(&self.db, query, None)
            .await
            .map_err(|err| err.to_string())?;
        Ok(Json(SearchResults {
            items: results
                .items
                .into_iter()
                .map(|game| game.item.into())
                .collect(),
            total: results.total,
        }))
    }

    #[tool(annotations(read_only_hint = true))]
    /// Get a published game's description, author, and play page by slug.
    async fn get_game(
        &self,
        Parameters(args): Parameters<GetGame>,
    ) -> Result<Json<GameDetails>, String> {
        let game = games::fetch_public_game(&self.db, args.slug.trim(), None)
            .await
            .map_err(|err| err.to_string())?;
        Ok(Json(GameDetails {
            game: game.item.into(),
            description: game.description,
        }))
    }
}

#[tool_handler(
    router = self.tool_router,
    name = "games-hub",
    instructions = "Browse published games. Resolve play_page paths against the origin of this MCP server."
)]
impl ServerHandler for GamesMcp {}

/// Mounts the public catalogue at a stateless Streamable HTTP endpoint.
pub(crate) fn endpoint(
    db: PgPool,
    public_host: Option<&str>,
) -> impl Endpoint<Output = Response> + use<> {
    let server = Arc::new(GamesMcp {
        db,
        tool_router: GamesMcp::tool_router(),
    });
    let mut config = StreamableHttpServerConfig::default()
        .with_legacy_session_mode(false)
        .with_json_response(true)
        .with_max_request_body_bytes(16 * 1024)
        .enforce_origin_validation();
    if let Some(host) = public_host.map(str::trim).filter(|host| !host.is_empty()) {
        config.allowed_hosts.push(host.to_owned());
    }

    StreamableHttpService::new(
        move || Ok(Arc::clone(&server)),
        Arc::new(NeverSessionManager::default()),
        config,
    )
    .compat()
}

#[cfg(test)]
mod tests {
    use poem::{Request, http::StatusCode};
    use serde_json::{Value, json};
    use sqlx::postgres::PgPoolOptions;

    use super::*;

    #[tokio::test]
    async fn http_lists_only_read_only_tools_and_checks_host_and_origin() {
        let db = PgPoolOptions::new()
            .connect_lazy("postgres://localhost/games_hub_test")
            .expect("valid test database URL");
        let endpoint = endpoint(db, Some("games.example.com"));
        let request = |host: &str| {
            Request::builder()
                .method(poem::http::Method::POST)
                .header("host", host)
                .header("accept", "application/json, text/event-stream")
                .header("content-type", "application/json")
                .header("mcp-protocol-version", "2025-11-25")
        };
        let body = json!({"jsonrpc": "2.0", "id": 1, "method": "tools/list"}).to_string();
        let response = endpoint
            .call(request("games.example.com").body(body.clone()))
            .await
            .expect("tool list response");
        assert_eq!(response.status(), StatusCode::OK);
        let response: Value = response
            .into_body()
            .into_json()
            .await
            .expect("JSON response");
        let tools = response["result"]["tools"].as_array().expect("tool list");
        let mut names: Vec<_> = tools.iter().map(|tool| tool["name"].as_str()).collect();
        names.sort_unstable();
        assert_eq!(names, [Some("get_game"), Some("search_games")]);
        assert!(
            tools
                .iter()
                .all(|tool| tool["annotations"]["readOnlyHint"] == true)
        );

        let response = endpoint
            .call(request("unknown.example.com").body(body.clone()))
            .await
            .expect("disallowed host response");
        assert_eq!(response.status(), StatusCode::FORBIDDEN);

        let response = endpoint
            .call(
                request("localhost:8080")
                    .header("origin", "null")
                    .body(body),
            )
            .await
            .expect("disallowed origin response");
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
    }
}
