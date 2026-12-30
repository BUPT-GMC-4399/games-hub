mod asset_cache;
mod auth;
mod avatar;
mod desktop_auth;
mod error;
mod events;
mod feedback;
mod games;
mod github_games;
mod images;
mod mcp;
mod mcp_tokens;
mod multiplayer;
mod oauth;
mod player_data;
mod runtime;
mod seed;
mod showcase;
mod social;
mod state;
mod upload_limits;

use std::{
    env,
    ffi::OsString,
    path::{Component, Path, PathBuf},
    sync::Arc,
    time::Duration,
};

use anyhow::{Context, Result};
use poem::{
    Endpoint, EndpointExt, Request, Response, Route, Server, delete, get, handler,
    http::{StatusCode, header},
    listener::TcpListener,
    middleware::{CookieJarManager, SizeLimit},
    patch, post, put,
    web::{Data, Json, Path as PathParam},
};
use serde_json::json;
use sqlx::postgres::PgPoolOptions;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tracing_subscriber::EnvFilter;

use crate::state::{AppConfig, AppState};

#[handler]
async fn health(Data(state): Data<&AppState>) -> (StatusCode, Json<serde_json::Value>) {
    match sqlx::query_scalar::<_, i32>("SELECT 1")
        .fetch_one(&state.db)
        .await
    {
        Ok(_) => (
            StatusCode::OK,
            Json(json!({
                "status": "ok",
                "version": option_env!("GAMES_HUB_RELEASE_TAG").unwrap_or("dev"),
                "revision": option_env!("GAMES_HUB_REVISION").unwrap_or("unknown"),
            })),
        ),
        Err(_) => (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({ "status": "db_unavailable" })),
        ),
    }
}

fn sanitize_docs_rel_path(raw: &str) -> Option<PathBuf> {
    if raw.contains('\\') || raw.contains('\0') {
        return None;
    }
    let trimmed = raw.trim_start_matches('/').trim_end_matches('/');
    let mut clean = PathBuf::new();
    for component in Path::new(trimmed).components() {
        match component {
            Component::Normal(seg) => clean.push(seg),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    Some(clean)
}

fn content_type_for_static(path: &Path) -> String {
    let mime = mime_guess::from_path(path)
        .first_or_octet_stream()
        .essence_str()
        .to_owned();
    if mime == "text/html" {
        "text/html; charset=utf-8".to_owned()
    } else if mime == "application/javascript" || mime == "text/javascript" {
        "text/javascript; charset=utf-8".to_owned()
    } else if mime == "text/css" {
        "text/css; charset=utf-8".to_owned()
    } else {
        mime
    }
}

fn docs_cache_control(rel: &Path, candidate: &Path) -> &'static str {
    let is_hashed_asset = matches!(
        rel.components().next(),
        Some(Component::Normal(first)) if first == "assets"
    );
    if is_hashed_asset {
        "public, max-age=31536000, immutable"
    } else if candidate.extension().and_then(|e| e.to_str()) == Some("html") {
        "no-cache"
    } else {
        "public, max-age=300"
    }
}

async fn serve_docs_from(docs_dir: &Path, raw_rel: &str) -> Response {
    if let Some(clean_rel) = sanitize_docs_rel_path(raw_rel) {
        let mut candidates = Vec::with_capacity(3);
        if clean_rel.as_os_str().is_empty() {
            candidates.push(docs_dir.join("index.html"));
        } else {
            let direct = docs_dir.join(&clean_rel);
            candidates.push(direct.clone());
            candidates.push(direct.join("index.html"));
            if clean_rel.extension().and_then(|e| e.to_str()) != Some("html") {
                let mut html_name = OsString::from(direct.as_os_str());
                html_name.push(".html");
                candidates.push(PathBuf::from(html_name));
            }
        }

        for candidate in candidates {
            if candidate.is_file()
                && let Ok(bytes) = tokio::fs::read(&candidate).await
            {
                return Response::builder()
                    .status(StatusCode::OK)
                    .header(header::CONTENT_TYPE, content_type_for_static(&candidate))
                    .header(
                        header::CACHE_CONTROL,
                        docs_cache_control(&clean_rel, &candidate),
                    )
                    .body(bytes);
            }
        }
    }

    let not_found_page = docs_dir.join("404.html");
    if not_found_page.is_file()
        && let Ok(bytes) = tokio::fs::read(&not_found_page).await
    {
        return Response::builder()
            .status(StatusCode::NOT_FOUND)
            .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
            .header(header::CACHE_CONTROL, "no-cache")
            .body(bytes);
    }

    Response::builder()
        .status(StatusCode::NOT_FOUND)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .body("docs not built yet")
}

#[handler]
async fn redirect_docs() -> Response {
    Response::builder()
        .status(StatusCode::PERMANENT_REDIRECT)
        .header(header::LOCATION, "/docs/")
        .finish()
}

#[handler]
async fn serve_docs_root(Data(state): Data<&AppState>) -> Response {
    serve_docs_from(&state.cfg.docs_dir, "").await
}

#[handler]
async fn serve_docs_path(
    Data(state): Data<&AppState>,
    PathParam(path): PathParam<String>,
) -> Response {
    serve_docs_from(&state.cfg.docs_dir, &path).await
}

#[handler]
async fn serve_spa(
    Data(state): Data<&AppState>,
    asset_cache: Option<Data<&Arc<asset_cache::AssetCache>>>,
    req: &Request,
) -> Response {
    let raw_path = req.uri().path().trim_start_matches('/');
    let dist = &state.cfg.frontend_dir;
    let wants_gzip = games::accepts_gzip(req);

    if !raw_path.is_empty() && !raw_path.contains("..") && !raw_path.contains('\\') {
        let candidate = dist.join(raw_path);
        if candidate.is_file() {
            let cache = if raw_path.starts_with("assets/") {
                "public, max-age=31536000, immutable"
            } else {
                "public, max-age=300"
            };
            if let Some(Data(ac)) = asset_cache.as_ref()
                && let Some(cached) = ac.get_or_load_spa(&candidate).await
            {
                let mut builder = Response::builder()
                    .status(StatusCode::OK)
                    .header(header::CONTENT_TYPE, cached.mime.clone())
                    .header(header::CACHE_CONTROL, cache);
                if cached.gzip.is_some() {
                    builder = builder.header(header::VARY, "Accept-Encoding");
                }
                if wants_gzip && let Some(ref gz) = cached.gzip {
                    return builder
                        .header(header::CONTENT_ENCODING, "gzip")
                        .body(gz.clone());
                }
                return builder.body(cached.raw.clone());
            }
            if let Ok(bytes) = tokio::fs::read(&candidate).await {
                return Response::builder()
                    .status(StatusCode::OK)
                    .header(header::CONTENT_TYPE, content_type_for_static(&candidate))
                    .header(header::CACHE_CONTROL, cache)
                    .body(bytes);
            }
        }
    }

    let index = dist.join("index.html");
    if let Some(Data(ac)) = asset_cache.as_ref()
        && let Some(cached) = ac.get_or_load_spa(&index).await
    {
        let mut builder = Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
            .header(header::CACHE_CONTROL, "no-cache");
        if cached.gzip.is_some() {
            builder = builder.header(header::VARY, "Accept-Encoding");
        }
        if wants_gzip && let Some(ref gz) = cached.gzip {
            return builder
                .header(header::CONTENT_ENCODING, "gzip")
                .body(gz.clone());
        }
        return builder.body(cached.raw.clone());
    }

    match tokio::fs::read(index).await {
        Ok(bytes) => Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
            .header(header::CACHE_CONTROL, "no-cache")
            .body(bytes),
        Err(_) => Response::builder()
            .status(StatusCode::NOT_FOUND)
            .body("frontend not built yet"),
    }
}

async fn run_healthcheck(port: u16) -> Result<()> {
    const REQ: &[u8] = b"GET /api/health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n";
    let status_line = tokio::time::timeout(Duration::from_secs(3), async {
        let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", port)).await?;
        stream.write_all(REQ).await?;
        let mut line = String::new();
        BufReader::new(stream)
            .take(512)
            .read_line(&mut line)
            .await?;
        Ok::<_, std::io::Error>(line)
    })
    .await
    .context("healthcheck request timed out")??;

    let mut fields = status_line.split_ascii_whitespace();
    if matches!(fields.next(), Some("HTTP/1.1" | "HTTP/1.0")) && fields.next() == Some("200") {
        Ok(())
    } else {
        anyhow::bail!("unhealthy response: {}", status_line.trim_end())
    }
}

async fn connect_db_with_retry(database_url: &str) -> Result<sqlx::PgPool> {
    let mut last_err = None;
    for attempt in 1..=15 {
        match PgPoolOptions::new()
            .max_connections(32)
            .acquire_timeout(Duration::from_secs(8))
            .connect(database_url)
            .await
        {
            Ok(pool) => return Ok(pool),
            Err(err) => {
                tracing::warn!("database connect attempt {attempt}/15 failed: {err}");
                last_err = Some(err);
                tokio::time::sleep(Duration::from_secs(2)).await;
            }
        }
    }
    Err(last_err
        .map(anyhow::Error::from)
        .unwrap_or_else(|| anyhow::anyhow!("database connection failed")))
}

#[tokio::main]
async fn main() -> Result<()> {
    let port: u16 = env::var("PORT")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(8080);

    if env::args().any(|a| a == "--healthcheck") {
        return run_healthcheck(port).await;
    }

    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .init();

    let database_url =
        env::var("DATABASE_URL").context("DATABASE_URL environment variable must be set")?;
    let data_dir = PathBuf::from(env::var("DATA_DIR").unwrap_or_else(|_| "./data".into()));
    let frontend_dir =
        PathBuf::from(env::var("FRONTEND_DIR").unwrap_or_else(|_| "../frontend/dist".into()));
    let docs_dir = env::var("DOCS_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| frontend_dir.join("docs"));
    let cookie_secure = env::var("COOKIE_SECURE")
        .map(|v| matches!(v.as_str(), "1" | "true" | "TRUE"))
        .unwrap_or(false);

    std::fs::create_dir_all(data_dir.join("games"))?;
    std::fs::create_dir_all(data_dir.join("covers"))?;

    upload_limits::init(&data_dir)?;
    let db = connect_db_with_retry(&database_url).await?;
    sqlx::migrate!("./migrations").run(&db).await?;

    if let Ok(admin_list) = env::var("ADMIN_USERNAMES") {
        auth::promote_env_admins(&db, &admin_list).await?;
    }

    let http = reqwest::Client::builder()
        .timeout(Duration::from_secs(12))
        .build()
        .context("build outbound HTTP client")?;

    let mut github_games = github_games::GithubGames::from_env()?;
    github_games.org = github_games::org::Client::load(&data_dir)?;
    let state = AppState {
        db,
        http,
        github_games: Arc::new(github_games),
        cfg: Arc::new(AppConfig {
            data_dir,
            frontend_dir,
            docs_dir,
            cookie_secure,
        }),
    };

    seed::seed_if_empty(&state).await?;
    tokio::spawn(github_games::maintain(state.clone()));
    if state.github_games.enabled() {
        tokio::spawn(github_games::manage_repositories(state.clone()));
        tokio::spawn(github_games::manage_publications(state.clone()));
    }

    tokio::spawn(github_games::org::worker(state.clone()));
    let app = github_games::org::routes(events::add_routes(Route::new()))
        .at(
            "/mcp",
            mcp::endpoint(state.clone(), env::var("MCP_ALLOWED_HOST").ok().as_deref()),
        )
        .at("/api/health", get(health))
        .at("/api/upload-limits", get(upload_limits::public_limits))
        .at("/api/auth/config", get(oauth::public_auth_config))
        .at("/api/auth/register", post(auth::register))
        .at("/api/auth/login", post(auth::login))
        .at("/api/auth/logout", post(auth::logout))
        .at("/api/auth/me", get(auth::me).patch(auth::update_me))
        .at("/api/auth/password", get(auth::password_status).patch(auth::change_password))
        .at("/api/auth/avatar", put(avatar::upload).delete(avatar::remove))
        .at("/api/auth/mcp-tokens", get(mcp_tokens::list).post(mcp_tokens::create))
        .at("/api/auth/mcp-tokens/:id", delete(mcp_tokens::revoke))
        .at("/api/avatars/:id", get(avatar::get))
        .at("/api/dashboard", get(social::dashboard))
        .at("/api/dashboard/history", get(player_data::history))
        .at("/api/player-data/:id", post(player_data::data).with(SizeLimit::new(player_data::MAX_REQUEST_BYTES)))
        .at("/api/dashboard/feedback", get(feedback::inbox))
        .at("/api/dashboard/feedback/:id/screenshot", get(feedback::screenshot))
        .at("/api/feedback/:game_id", post(feedback::submit).with(SizeLimit::new(feedback::MAX_REQUEST_BYTES)))
        .at("/api/auth/desktop/github/start", get(oauth::desktop_start))
        .at("/api/auth/desktop/exchange", post(desktop_auth::exchange).with(SizeLimit::new(2048)))
        .at("/api/auth/github/start", get(oauth::github_start))
        .at("/api/auth/github/callback", get(oauth::github_callback))
        .at("/api/auth/github/link", post(oauth::github_link))
        .at("/api/auth/github/unlink", post(oauth::unlink_github))
        .at(
            "/api/admin/settings",
            get(oauth::get_admin_settings).patch(oauth::update_admin_settings),
        )
        .at("/api/admin/users", get(oauth::list_admin_users))
        .at("/api/admin/users/:id/role", patch(oauth::update_user_role))
        .at(
            "/api/games",
            get(games::list_games).post(games::upload_game),
        )
        .at("/api/my-games", get(games::list_my_games))
        .at("/api/github/game-repository", github_games::repository_endpoint())
        .at("/api/my-games/:id/github-release", get(github_games::publication))
        .at("/api/my-games/:id/rollback", post(github_games::rollback))
        .at("/api/my-games/:id/runtime-logs", get(runtime::recent))
        .at(
            "/api/my-games/:id",
            get(games::get_my_game)
                .patch(games::update_my_game)
                .delete(games::delete_my_game),
        )
        .at("/api/my-games/:id/cover/:file", get(games::serve_my_cover))
        .at(
            "/api/games/:slug",
            get(games::get_game)
                .patch(games::update_game)
                .delete(games::delete_game),
        )
        .at("/api/native/:id/:sha256", get(games::download_exe))
        .at("/api/showcase/:id/:file", get(showcase::serve))
        .at("/api/games/:slug/play", post(games::record_play))
        .at("/api/runtime-logs", post(runtime::report).with(SizeLimit::new(runtime::MAX_BYTES)))
        .at("/api/games/:slug/multiplayer-ticket", post(multiplayer::issue_ticket))
        .at("/multiplayer/ws", get(multiplayer::connect))
        .at("/multiplayer/voice", get(multiplayer::voice::connect))
        .at("/api/games/:slug/like", post(social::toggle_like))
        .at(
            "/api/games/:slug/comments",
            get(social::list_comments).post(social::create_comment),
        )
        .at("/api/comments/:id", delete(social::delete_comment))
        .at("/api/users/:username", get(social::get_profile))
        .at("/api/users/:username/follow", post(social::toggle_follow))
        .at("/play-files/:id/*path", get(games::serve_play_file))
        .at("/covers/:file", get(games::serve_cover))
        .at("/docs", get(redirect_docs))
        .at("/docs/", get(serve_docs_root))
        .at("/docs/*path", get(serve_docs_path))
        .at("/", get(serve_spa))
        .at("/*path", get(serve_spa))
        .with(CookieJarManager::new())
        .around(|endpoint, req| async move {
            let request_id = uuid::Uuid::new_v4();
            let method = req.method().clone();
            let started = std::time::Instant::now();
            let span = tracing::info_span!("http_request", %request_id, %method);
            use tracing::Instrument;
            async move {
                let result = endpoint.call(req).await;
                let status = match &result {
                    Ok(response) => response.status(),
                    Err(error) => error.status(),
                };
                // OAuth callbacks carry authorization codes in the query string.
                tracing::info!(event = "http_response", %status, elapsed_ms = started.elapsed().as_millis());
                result
            }
            .instrument(span)
            .await
        })
        .data(state)
        .data(Arc::new(asset_cache::AssetCache::new(Duration::from_secs(
            15,
        ))))
        .data(Arc::new(desktop_auth::Codes::default()))
        .data(Arc::new(runtime::Tickets::default()))
        .data(Arc::new(multiplayer::Multiplayer::new()));

    let host = env::var("HOST").unwrap_or_else(|_| "0.0.0.0".into());
    let addr = format!("{host}:{port}");
    tracing::info!("games-hub listening on http://{addr}");
    Server::new(TcpListener::bind(&addr))
        .run_with_graceful_shutdown(
            app,
            async {
                let _ = tokio::signal::ctrl_c().await;
            },
            Some(Duration::from_secs(5)),
        )
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use poem::http::Uri;

    fn docs_test_app(docs_dir: PathBuf) -> impl Endpoint<Output = Response> {
        #[handler]
        async fn test_docs_root(Data(dir): Data<&PathBuf>) -> Response {
            serve_docs_from(dir, "").await
        }

        #[handler]
        async fn test_docs_path(
            Data(dir): Data<&PathBuf>,
            PathParam(path): PathParam<String>,
        ) -> Response {
            serve_docs_from(dir, &path).await
        }

        #[handler]
        async fn test_spa_fallback() -> &'static str {
            "spa-fallback"
        }

        Route::new()
            .at("/docs", get(redirect_docs))
            .at("/docs/", get(test_docs_root))
            .at("/docs/*path", get(test_docs_path))
            .at("/*path", get(test_spa_fallback))
            .data(docs_dir)
    }

    async fn get_path(app: &impl Endpoint<Output = Response>, path: &str) -> (Response, String) {
        let req = Request::builder()
            .uri(path.parse::<Uri>().expect("valid uri"))
            .finish();
        let mut resp = app.get_response(req).await;
        let body = resp.take_body().into_string().await.expect("read body");
        (resp, body)
    }

    #[tokio::test]
    async fn docs_routes_serve_static_pages_clean_urls_assets_and_404() {
        let tmp = tempfile::tempdir().expect("create tempdir");
        let root = tmp.path();
        let docs = root.join("docs");
        std::fs::create_dir_all(docs.join("guide")).unwrap();
        std::fs::create_dir_all(docs.join("multiplayer")).unwrap();
        std::fs::create_dir_all(docs.join("assets/chunks")).unwrap();
        std::fs::write(root.join("secret.txt"), "top-secret").unwrap();
        std::fs::write(docs.join("index.html"), "<h1>Docs Home</h1>").unwrap();
        std::fs::write(docs.join("404.html"), "<h1>Docs 404</h1>").unwrap();
        std::fs::write(docs.join("guide/uploading-games.html"), "<h1>Upload</h1>").unwrap();
        std::fs::write(docs.join("multiplayer/index.html"), "<h1>Multiplayer</h1>").unwrap();
        std::fs::write(
            docs.join("assets/chunks/@localSearch.js"),
            "export default 1;",
        )
        .unwrap();

        let app = docs_test_app(docs);

        // /docs redirects to /docs/
        let (resp, _) = get_path(&app, "/docs").await;
        assert_eq!(resp.status(), StatusCode::PERMANENT_REDIRECT);
        assert_eq!(
            resp.header(header::LOCATION),
            Some("/docs/"),
            "/docs should redirect to /docs/"
        );

        // /docs/ serves docs/index.html
        let (resp, body) = get_path(&app, "/docs/").await;
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.header(header::CONTENT_TYPE),
            Some("text/html; charset=utf-8")
        );
        assert_eq!(resp.header(header::CACHE_CONTROL), Some("no-cache"));
        assert_eq!(body, "<h1>Docs Home</h1>");

        // Clean URL resolves .html file
        let (resp, body) = get_path(&app, "/docs/guide/uploading-games").await;
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(body, "<h1>Upload</h1>");

        // Directory routes resolve index.html with or without trailing slash
        let (resp, body) = get_path(&app, "/docs/multiplayer/").await;
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(body, "<h1>Multiplayer</h1>");
        let (resp, body) = get_path(&app, "/docs/multiplayer").await;
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(body, "<h1>Multiplayer</h1>");

        // Hashed assets get immutable cache header and decoded @ filename
        let (resp, body) = get_path(&app, "/docs/assets/chunks/%40localSearch.js").await;
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.header(header::CONTENT_TYPE),
            Some("text/javascript; charset=utf-8")
        );
        assert_eq!(
            resp.header(header::CACHE_CONTROL),
            Some("public, max-age=31536000, immutable")
        );
        assert_eq!(body, "export default 1;");

        // Missing doc page returns 404 with docs 404.html (not SPA fallback)
        let (resp, body) = get_path(&app, "/docs/no-such-page").await;
        assert_eq!(resp.status(), StatusCode::NOT_FOUND);
        assert_eq!(body, "<h1>Docs 404</h1>");

        // Path traversal is rejected and never reads outside docs dir
        let (resp, body) = get_path(&app, "/docs/..%2Fsecret.txt").await;
        assert_eq!(resp.status(), StatusCode::NOT_FOUND);
        assert_eq!(body, "<h1>Docs 404</h1>");

        // Non-docs route still hits SPA fallback
        let (resp, body) = get_path(&app, "/play/neon-drift").await;
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(body, "spa-fallback");
    }
}
