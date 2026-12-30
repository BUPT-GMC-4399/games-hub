//! MCP tools for the public catalogue and authenticated creators.

use std::{sync::Arc, time::Instant};

use base64::{Engine, engine::general_purpose::STANDARD};
use poem::{
    Endpoint, EndpointExt, Request, Response,
    endpoint::TowerCompatExt,
    error::ResponseError,
    http::{HeaderValue, StatusCode, header, request::Parts},
};
use rmcp::{
    Json, ServerHandler,
    handler::server::{router::tool::ToolRouter, tool::Extension, wrapper::Parameters},
    schemars::{self, JsonSchema},
    tool, tool_handler, tool_router,
    transport::streamable_http_server::{
        StreamableHttpServerConfig, StreamableHttpService, session::never::NeverSessionManager,
    },
};
use serde::{Deserialize, Serialize};
use tracing::Instrument;
use uuid::Uuid;

use crate::{
    error::{AppError, AppResult},
    games::{
        self, GameDetail, GameItem, GameKey, GameStatus, GameUpload, ListGamesQuery, MyGameCard,
        ParsedGameForm, UploadFile,
    },
    mcp_tokens::bearer_owner,
    state::AppState,
};

use crate::upload_limits::{self, MIB, limits};

struct GamesMcp {
    state: AppState,
    tool_router: ToolRouter<Self>,
}

#[derive(Clone)]
struct Owner {
    id: Uuid,
    request_span: tracing::Span,
}

impl Owner {
    fn from_request(parts: &Parts) -> Result<&Self, String> {
        parts
            .extensions
            .get::<Self>()
            .ok_or_else(|| "MCP bearer token required".to_owned())
    }
}

#[derive(Debug, Deserialize, JsonSchema)]
struct SearchGames {
    /// Search title, summary, and author name.
    q: Option<String>,
    /// Filter by category, for example `puzzle` or `arcade`. Specify `AI-Slop` to browse those prototypes separately.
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

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct GameChanges {
    /// Game title, required when creating a game. Maximum 80 characters.
    title: Option<String>,
    /// Custom URL slug. Omit to auto-generate on create or keep on edit.
    slug: Option<String>,
    /// Short introduction, maximum 200 characters.
    summary: Option<String>,
    /// Full description, maximum 4,000 characters.
    description: Option<String>,
    /// Category, such as `arcade`, `puzzle` or `action`.
    category: Option<String>,
    /// Up to three comma-separated tags. Use an empty string to clear them.
    tags: Option<String>,
    status: Option<GameStatus>,
    /// Single-file HTML source, size limited by /api/upload-limits. Mutually exclusive with zip_base64.
    html: Option<String>,
    /// Standard Base64-encoded browser game ZIP, size limited by /api/upload-limits.
    zip_base64: Option<String>,
    cover: Option<CoverUpload>,
    /// Remove the current cover. Mutually exclusive with cover.
    #[serde(default)]
    remove_cover: bool,
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct CoverUpload {
    /// Image filename ending in PNG, JPG, JPEG, WebP or GIF.
    filename: String,
    /// Standard Base64-encoded image. See /api/upload-limits for file and request sizes.
    content_base64: String,
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct MyGameId {
    /// Game UUID from list_my_games or upload_game.
    #[schemars(with = "String")]
    game_id: Uuid,
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct UpdateMyGame {
    /// Game UUID from list_my_games or upload_game.
    #[schemars(with = "String")]
    game_id: Uuid,
    /// Fields and files to update. Omitted fields retain their existing values.
    changes: GameChanges,
}

#[derive(Debug, Serialize, JsonSchema)]
struct MyGames {
    items: Vec<MyGameCard>,
}

#[derive(Debug, Serialize, JsonSchema)]
struct ManagedGame {
    id: String,
    slug: String,
    title: String,
    summary: String,
    description: String,
    category: String,
    tags: Vec<String>,
    status: GameStatus,
    kind: Option<String>,
    file_size_bytes: i64,
    cover_url: Option<String>,
    manage_page: String,
    play_page: Option<String>,
}

impl From<GameDetail> for ManagedGame {
    fn from(game: GameDetail) -> Self {
        let item = game.item;
        Self {
            id: item.id.to_string(),
            manage_page: format!("/manage/games/{}", item.id),
            play_page: (item.status == GameStatus::Published)
                .then(|| format!("/play/{}", item.slug)),
            slug: item.slug,
            title: item.title,
            summary: item.summary,
            description: game.description,
            category: item.category,
            tags: item.tags,
            status: item.status,
            kind: item.kind,
            file_size_bytes: item.file_size_bytes,
            cover_url: game.cover_url,
        }
    }
}

fn decode_file(encoded: &str, field: &str, limit: usize) -> AppResult<Vec<u8>> {
    let too_large =
        || AppError::bad_request(format!("{field} exceeds {} MiB", limit / 1024 / 1024));
    if encoded.len() > limit.div_ceil(3) * 4 {
        return Err(too_large());
    }
    let bytes = STANDARD
        .decode(encoded)
        .map_err(|_| AppError::bad_request(format!("{field} must be valid standard Base64")))?;
    if bytes.len() > limit {
        return Err(too_large());
    }
    Ok(bytes)
}

impl GameChanges {
    fn into_form(self, state: &AppState) -> AppResult<ParsedGameForm> {
        if self.remove_cover && self.cover.is_some() {
            return Err(AppError::bad_request(
                "provide either cover or remove_cover",
            ));
        }
        let archive_slot = self
            .zip_base64
            .as_ref()
            .map(|_| upload_limits::archive_slot())
            .transpose()?;
        let game_file = match (self.html, self.zip_base64) {
            (Some(_), Some(_)) => {
                return Err(AppError::bad_request("provide either html or zip_base64"));
            }
            (Some(html), None) => {
                if html.len() > limits().mcp_file_mib * MIB {
                    return Err(AppError::bad_request(format!(
                        "html exceeds {} MiB",
                        limits().mcp_file_mib
                    )));
                }
                Some(GameUpload::Html(UploadFile::from_bytes(
                    &state.games_dir(),
                    html.as_bytes(),
                )?))
            }
            (None, Some(encoded)) => {
                let data = decode_file(&encoded, "zip_base64", limits().mcp_file_mib * MIB)?;
                Some(GameUpload::Zip(UploadFile::from_bytes(
                    &state.games_dir(),
                    &data,
                )?))
            }
            (None, None) => None,
        };
        let cover_file = if let Some(cover) = self.cover {
            let data = decode_file(
                &cover.content_base64,
                "cover",
                limits().mcp_request_mib * MIB,
            )?;
            Some((
                cover.filename,
                UploadFile::from_bytes(&state.covers_dir(), &data)?,
            ))
        } else {
            None
        };
        Ok(ParsedGameForm {
            title: self.title,
            slug: self.slug,
            summary: self.summary,
            description: self.description,
            category: self.category,
            tags: self.tags,
            status: self.status,
            game_file,
            archive_slot,
            cover_file,
            remove_cover: self.remove_cover,
            ..Default::default()
        })
    }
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
        let results = games::query_games(&self.state.db, query, None, false)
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
        let game = games::fetch_public_game(&self.state.db, args.slug.trim(), None, false)
            .await
            .map_err(|err| err.to_string())?;
        Ok(Json(GameDetails {
            game: game.item.into(),
            description: game.description,
        }))
    }
}

#[tool_router(router = creator_tools)]
impl GamesMcp {
    #[tool(annotations(read_only_hint = true, open_world_hint = false))]
    /// List games owned by the token's account, including drafts.
    async fn list_my_games(
        &self,
        Extension(parts): Extension<Parts>,
    ) -> Result<Json<MyGames>, String> {
        let owner = Owner::from_request(&parts)?;
        let items = games::fetch_my_games(&self.state.db, owner.id)
            .await
            .map_err(|err| err.to_string())?;
        Ok(Json(MyGames { items }))
    }

    #[tool(annotations(read_only_hint = true, open_world_hint = false))]
    /// Get an owned game's editable details by UUID, including drafts.
    async fn get_my_game(
        &self,
        Parameters(args): Parameters<MyGameId>,
        Extension(parts): Extension<Parts>,
    ) -> Result<Json<ManagedGame>, String> {
        let owner = Owner::from_request(&parts)?;
        let game = games::fetch_my_game(&self.state.db, owner.id, args.game_id)
            .await
            .map_err(|err| err.to_string())?;
        Ok(Json(game.into()))
    }

    #[tool(annotations(
        read_only_hint = false,
        destructive_hint = false,
        idempotent_hint = false,
        open_world_hint = false
    ))]
    /// Create a personal game with a title and optional HTML or ZIP. Defaults to a draft. Set status to published explicitly to make it public.
    async fn upload_game(
        &self,
        Parameters(args): Parameters<GameChanges>,
        Extension(parts): Extension<Parts>,
    ) -> Result<Json<ManagedGame>, String> {
        self.save("upload_game", Owner::from_request(&parts)?, None, args)
            .await
    }

    #[tool(annotations(
        read_only_hint = false,
        destructive_hint = true,
        idempotent_hint = false,
        open_world_hint = false
    ))]
    /// Edit an owned game, including replacing files, removing its cover, or changing publication status.
    async fn update_my_game(
        &self,
        Parameters(args): Parameters<UpdateMyGame>,
        Extension(parts): Extension<Parts>,
    ) -> Result<Json<ManagedGame>, String> {
        self.save(
            "update_my_game",
            Owner::from_request(&parts)?,
            Some(args.game_id),
            args.changes,
        )
        .await
    }

    async fn save(
        &self,
        tool: &'static str,
        owner: &Owner,
        id: Option<Uuid>,
        mut changes: GameChanges,
    ) -> Result<Json<ManagedGame>, String> {
        if id.is_none() && changes.status.is_none() {
            changes.status = Some(GameStatus::Draft);
        }
        let started = Instant::now();
        let state = self.state.clone();
        let author_id = owner.id;
        // Finish the file and database update once started, even if the client disconnects.
        let result = tokio::spawn(async move {
            let file_state = state.clone();
            let result = async {
                let form = tokio::task::spawn_blocking(move || changes.into_form(&file_state))
                    .await
                    .map_err(AppError::internal)??;
                games::save_game(&state, author_id, id.map(GameKey::Id), form).await
            }.await;
            let status = result.as_ref().map_or_else(AppError::status, |_| StatusCode::OK);
            tracing::info!(event = "mcp_game_write", tool, %status, elapsed_ms = started.elapsed().as_millis());
            result
        }.instrument(owner.request_span.clone()))
        .await.map_err(|err| AppError::internal(err).to_string())?;
        result
            .map(|game| Json(game.into()))
            .map_err(|err| err.to_string())
    }
}

#[tool_handler(
    router = self.tool_router,
    name = "games-hub",
    instructions = "Browse published games or manage your own games with a bearer token. Resolve play_page and manage_page paths against this server's origin."
)]
impl ServerHandler for GamesMcp {}

/// Mounts the public and creator tools at the same stateless Streamable HTTP endpoint.
pub(crate) fn endpoint(
    state: AppState,
    public_host: Option<&str>,
) -> impl Endpoint<Output = Response> + use<> {
    let mut config = StreamableHttpServerConfig::default()
        .with_legacy_session_mode(false)
        .with_json_response(true)
        .enforce_origin_validation();
    if let Some(host) = public_host.map(str::trim).filter(|host| !host.is_empty()) {
        config.allowed_hosts.push(host.to_owned());
    }

    let public = mcp_service(
        state.clone(),
        GamesMcp::tool_router(),
        config.clone().with_max_request_body_bytes(16 * 1024),
    );
    let creator = Arc::new(mcp_service(
        state.clone(),
        GamesMcp::tool_router() + GamesMcp::creator_tools(),
        config.with_max_request_body_bytes(limits().mcp_request_mib * MIB),
    ));

    public.around(move |public, mut req: Request| {
        let creator = Arc::clone(&creator);
        let db = state.db.clone();
        async move {
            if req.headers().contains_key(header::ORIGIN) {
                return public.call(req).await;
            }
            match bearer_owner(&db, &req).await {
                Ok(Some(id)) => {
                    req.headers_mut().remove(header::AUTHORIZATION);
                    req.extensions_mut().insert(Owner {
                        id,
                        request_span: tracing::Span::current(),
                    });
                    creator.call(req).await
                }
                Ok(None) => public.call(req).await,
                Err(err) => {
                    let mut response = err.as_response();
                    if response.status() == StatusCode::UNAUTHORIZED {
                        response.headers_mut().insert(
                            header::WWW_AUTHENTICATE,
                            HeaderValue::from_static(
                                "Bearer realm=\"games-hub\", error=\"invalid_token\"",
                            ),
                        );
                    }
                    Ok(response)
                }
            }
        }
    })
}

fn mcp_service(
    state: AppState,
    tool_router: ToolRouter<GamesMcp>,
    config: StreamableHttpServerConfig,
) -> impl Endpoint<Output = Response> {
    let server = Arc::new(GamesMcp { state, tool_router });
    StreamableHttpService::new(
        move || Ok(Arc::clone(&server)),
        Arc::new(NeverSessionManager::default()),
        config,
    )
    .compat()
}

#[cfg(test)]
mod tests {
    use poem::{Route, delete, get, http::Method, middleware::CookieJarManager, patch, post};
    use serde_json::{Value, json};
    use sqlx::{PgPool, postgres::PgPoolOptions};
    use std::io::Write;

    use super::*;
    use crate::{auth, github_games::GithubGames, mcp_tokens, state::AppConfig};

    fn test_state(db: PgPool, dir: &std::path::Path) -> AppState {
        AppState {
            db,
            http: reqwest::Client::new(),
            github_games: Arc::new(GithubGames::default()),
            cfg: Arc::new(AppConfig {
                data_dir: dir.to_path_buf(),
                frontend_dir: dir.join("frontend"),
                docs_dir: dir.join("docs"),
                cookie_secure: false,
            }),
        }
    }

    fn mcp_request(host: &str) -> poem::RequestBuilder {
        Request::builder()
            .uri("/mcp".parse().unwrap())
            .method(Method::POST)
            .header("host", host)
            .header("accept", "application/json, text/event-stream")
            .header("content-type", "application/json")
            .header("mcp-protocol-version", "2025-11-25")
    }

    #[tokio::test]
    async fn http_lists_only_read_only_tools_and_checks_host_and_origin() {
        let db = PgPoolOptions::new()
            .connect_lazy("postgres://localhost/games_hub_test")
            .expect("valid test database URL");
        let dir = tempfile::tempdir().unwrap();
        let endpoint = endpoint(test_state(db, dir.path()), Some("games.example.com"));
        let body = json!({"jsonrpc": "2.0", "id": 1, "method": "tools/list"}).to_string();
        let response = endpoint
            .call(mcp_request("games.example.com").body(body.clone()))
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
            .call(mcp_request("unknown.example.com").body(body.clone()))
            .await
            .expect("disallowed host response");
        assert_eq!(response.status(), StatusCode::FORBIDDEN);

        let response = endpoint
            .call(
                mcp_request("localhost:8080")
                    .header("origin", "null")
                    .header("authorization", "Bearer invalid")
                    .body(body.clone()),
            )
            .await
            .expect("disallowed origin response");
        assert_eq!(response.status(), StatusCode::FORBIDDEN);

        let response = endpoint
            .call(
                mcp_request("localhost")
                    .header("authorization", "Bearer invalid")
                    .body(body),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        assert!(response.headers().contains_key(header::WWW_AUTHENTICATE));

        let response = endpoint
            .call(
                mcp_request("localhost").body(
                    json!({
                        "jsonrpc": "2.0", "id": 1, "method": "tools/call",
                        "params": { "name": "upload_game", "arguments": { "title": "Anonymous" } }
                    })
                    .to_string(),
                ),
            )
            .await
            .unwrap()
            .into_body()
            .into_json::<Value>()
            .await
            .unwrap();
        assert!(response["error"].is_object());
    }

    #[sqlx::test(migrations = "./migrations")]
    #[ignore = "requires a local PostgreSQL DATABASE_URL"]
    async fn creator_uploads_edits_and_revokes_token(db: PgPool) {
        let dir = tempfile::tempdir().unwrap();
        let state = test_state(db.clone(), dir.path());
        std::fs::create_dir_all(state.games_dir()).unwrap();
        std::fs::create_dir_all(state.covers_dir()).unwrap();
        let mut cookies = Vec::new();
        for name in ["first_creator", "second_creator"] {
            let id = Uuid::new_v4();
            sqlx::query("INSERT INTO users (id, username, display_name, password_hash) VALUES ($1, $2, $2, '')")
                .bind(id).bind(name).execute(&db).await.unwrap();
            let session = auth::new_session(&state, &db, id).await.unwrap();
            cookies.push(format!("{}={}", session.name(), session.value_str()));
        }
        let app = Route::new()
            .at("/mcp", endpoint(state.clone(), None))
            .at("/tokens", get(mcp_tokens::list).post(mcp_tokens::create))
            .at("/tokens/:id", delete(mcp_tokens::revoke))
            .at("/api/games", post(games::upload_game))
            .at("/api/my-games/:id", patch(games::update_my_game))
            .with(CookieJarManager::new())
            .data(state);

        let mut created = Vec::new();
        for cookie in &cookies {
            let response = app
                .get_response(
                    Request::builder()
                        .method(Method::POST)
                        .uri("/tokens".parse().unwrap())
                        .header("cookie", cookie.as_str())
                        .header("content-type", "application/json")
                        .body(r#"{"name":"Test client"}"#),
                )
                .await;
            assert_eq!(response.status(), StatusCode::CREATED);
            assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
            let value = response.into_body().into_json::<Value>().await.unwrap();
            created.push((
                value["info"]["id"].as_str().unwrap().to_owned(),
                format!("Bearer {}", value["token"].as_str().unwrap()),
            ));
        }
        let (token_id, token) = &created[0];
        let other = &created[1].1;
        let listed = app
            .get_response(
                Request::builder()
                    .uri("/tokens".parse().unwrap())
                    .header("cookie", cookies[0].as_str())
                    .finish(),
            )
            .await;
        let listed = listed.into_body().into_json::<Value>().await.unwrap();
        assert_eq!(listed.as_array().unwrap().len(), 1);
        assert_eq!(listed[0].as_object().unwrap().len(), 3);

        async fn rpc(
            app: &impl Endpoint,
            token: Option<&str>,
            method: &str,
            params: Value,
        ) -> Value {
            let mut req = mcp_request("localhost");
            if let Some(token) = token {
                req = req.header("authorization", token);
            }
            let response = app
                .get_response(req.body(
                    json!({"jsonrpc":"2.0", "id":1,"method":method,"params":params}).to_string(),
                ))
                .await;
            assert_eq!(response.status(), StatusCode::OK);
            response.into_body().into_json().await.unwrap()
        }
        let call = |token, name, arguments| {
            rpc(
                &app,
                token,
                "tools/call",
                json!({"name":name,"arguments":arguments}),
            )
        };

        let tools = rpc(&app, Some(token), "tools/list", json!({})).await;
        let tools = tools["result"]["tools"].as_array().unwrap();
        assert_eq!(tools.len(), 6);
        assert!(
            tools.iter().any(|tool| tool["name"] == "upload_game"
                && tool["annotations"]["readOnlyHint"] == false)
        );

        let draft = call(
            Some(token),
            "upload_game",
            json!({
                "title":"Fixture","slug":"fixture","html":"<!doctype html><p>fixture</p>",
                "cover":{"filename":"cover.png","content_base64":STANDARD.encode(vec![1; 5 * 1024 * 1024 + 1])}
            }),
        )
        .await;
        let draft = &draft["result"]["structuredContent"];
        let id = draft["id"].as_str().unwrap();
        assert_eq!(draft["status"], "draft");
        assert_eq!(draft["kind"], "single_html");
        assert!(draft["cover_url"].as_str().unwrap().ends_with(".png"));
        let listed = call(Some(token), "list_my_games", json!({})).await;
        assert_eq!(listed["result"]["structuredContent"]["items"][0]["id"], id);
        let hidden = call(None, "get_game", json!({"slug":"fixture"})).await;
        assert_eq!(hidden["result"]["isError"], true);
        let denied = call(
            Some(other),
            "update_my_game",
            json!({"game_id":id,"changes":{"title":"Denied"}}),
        )
        .await;
        assert_eq!(denied["result"]["isError"], true);

        let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        zip.start_file("index.html", zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(b"<!doctype html><p>updated</p>").unwrap();
        let zip = STANDARD.encode(zip.finish().unwrap().into_inner());
        let updated = call(Some(token), "update_my_game", json!({"game_id":id,"changes":{"title":"Updated","status":"published","zip_base64":zip}})).await;
        let updated = &updated["result"]["structuredContent"];
        assert_eq!(updated["id"], id);
        assert_eq!(updated["slug"], "fixture");
        assert_eq!(updated["title"], "Updated");
        assert_eq!(updated["kind"], "zip_bundle");
        assert_eq!(updated["play_page"], "/play/fixture");
        let seen = call(None, "get_game", json!({"slug":"fixture"})).await;
        assert_eq!(seen["result"]["structuredContent"]["title"], "Updated");

        let multipart = |method: Method, path: &str, body: &str| {
            Request::builder()
                .method(method)
                .uri(path.parse().unwrap())
                .header("authorization", token.as_str())
                .header("content-type", "multipart/form-data; boundary=fixture")
                .body(body.to_owned())
        };
        let changed = app.get_response(multipart(Method::PATCH, &format!("/api/my-games/{id}"),
            "--fixture\r\nContent-Disposition: form-data; name=\"summary\"\r\n\r\nMultipart edit\r\n--fixture--\r\n")).await;
        assert_eq!(changed.status(), StatusCode::OK);
        let detail = call(Some(token), "get_my_game", json!({"game_id":id})).await;
        assert_eq!(
            detail["result"]["structuredContent"]["summary"],
            "Multipart edit"
        );

        let token_path = format!("/tokens/{token_id}");
        for (cookie, expected) in [
            (&cookies[1], StatusCode::NOT_FOUND),
            (&cookies[0], StatusCode::NO_CONTENT),
        ] {
            let response = app
                .get_response(
                    Request::builder()
                        .method(Method::DELETE)
                        .uri(token_path.parse().unwrap())
                        .header("cookie", cookie.as_str())
                        .finish(),
                )
                .await;
            assert_eq!(response.status(), expected);
        }
        let response = app
            .get_response(
                mcp_request("localhost")
                    .header("authorization", token.as_str())
                    .body(r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#),
            )
            .await;
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    }
}
