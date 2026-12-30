use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
};

use poem::{
    Endpoint, EndpointExt, Route, Server, endpoint::make, http::Method, listener::TcpAcceptor,
    middleware::CookieJarManager, post,
};
use serde_json::json;

use super::*;
use crate::{
    auth,
    github_games::{self, GithubGames},
    state::AppConfig,
};

// GitHub is replaced by a loopback-only fixture. No real accounts, keys or repos.
#[sqlx::test(migrations = "./migrations")]
#[ignore = "requires a local PostgreSQL DATABASE_URL"]
async fn push_pull_pause_and_rollback(db: sqlx::PgPool) {
    let revision = Arc::new(AtomicUsize::new(1));
    let remote = revision.clone();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}/", listener.local_addr().unwrap());
    let fake = make(move |req: Request| {
        let rev = remote.load(Ordering::SeqCst);
        async move {
            let sha = rev.to_string().repeat(40);
            let path = req.uri().path().to_string();
            match path.as_str() {
                "/users/creator" => json!({"id":21, "type":"User"}).to_string(),
                "/orgs/Fixture/repos" => {
                    assert_eq!(req.method(), Method::POST);
                    let body = req.into_body().into_json::<serde_json::Value>().await.unwrap();
                    assert_eq!(body["name"], "games-21");
                    assert_eq!(body["private"], false);
                    json!({"id":42,"owner":{"type":"Organization","id":7},"visibility":"public",
                        "archived":false,"disabled":false,"full_name":"Fixture/games-21","default_branch":"main"}).to_string()
                }
                "/repos/Fixture/games-21/collaborators/creator" => {
                    assert_eq!(req.method(), Method::PUT);
                    let body = req.into_body().into_json::<serde_json::Value>().await.unwrap();
                    assert_eq!(body["permission"],"push");
                    "{}".to_owned()
                }
                "/repos/Fixture/games-21"|"/repositories/42"=>json!({
                    "id":42,"owner":{"type":"Organization","id":7},"visibility":"public","archived":false,
                    "disabled":false,"full_name":"Fixture/games-21","default_branch":"main"
                }).to_string(),
                "/repos/Fixture/games-21/commits"=>json!([{"sha":sha,"commit":{"tree":{"sha":sha}}}]).to_string(),
                _ if path.starts_with("/repos/Fixture/games-21/git/trees/")=>{
                    let mut tree=vec![json!({"mode":"100644","path":"demo/js/game.js","sha":"b".repeat(40),"size":2})];
                    if rev!=3{tree.push(json!({"mode":"100644","path":"demo/index.html","sha":sha,"size":2}));}
                    json!({"truncated":false,"tree":tree}).to_string()
                },
                _ if path.ends_with(&sha)=>format!("v{rev}"),
                _ if path.ends_with(&"b".repeat(40))=>"js".into(),
                _=>panic!("unexpected endpoint {path}"),
            }
        }
    });
    let server = tokio::spawn(
        Server::new_with_acceptor(TcpAcceptor::from_tokio(listener).unwrap()).run(fake),
    );
    let dir = tempfile::tempdir().unwrap();
    let mut github = GithubGames {
        client: reqwest::Client::builder().no_proxy().build().unwrap(),
        ..Default::default()
    };
    github.org.mock_api = Some(base.parse().unwrap());
    github.org.organization = "Fixture".into();
    let state = AppState {
        db: db.clone(),
        http: reqwest::Client::new(),
        github_games: Arc::new(github),
        cfg: Arc::new(AppConfig {
            data_dir: dir.path().into(),
            frontend_dir: dir.path().into(),
            docs_dir: dir.path().into(),
            cookie_secure: false,
        }),
    };
    std::fs::create_dir_all(state.games_dir()).unwrap();
    let id = Uuid::new_v4();
    let uid = Uuid::new_v4();
    sqlx::query("INSERT INTO users(id,username,display_name,password_hash,github_id,github_login) VALUES ($1,'author','demo','',21,'creator')")
        .bind(uid).execute(&db).await.unwrap();
    sqlx::query("INSERT INTO games(id,author_id,slug,title,status,entry_file) VALUES ($1,$2,'test','Demo','draft',NULL)")
        .bind(id).bind(uid).execute(&db).await.unwrap();
    let cookie = auth::new_session(&state, &db, uid).await.unwrap();
    let cookie = format!("{}={}", cookie.name(), cookie.value_str());
    let app = super::super::routes(Route::new())
        .at("/rollback/:id", post(github_games::rollback))
        .with(CookieJarManager::new())
        .data(state.clone());
    let call = |method: Method, path: &str, payload: serde_json::Value| {
        let body = payload.to_string();
        let mut mac = Hmac::<Sha256>::new_from_slice(b"synthetic-webhook-key").unwrap();
        mac.update(body.as_bytes());
        app.get_response(
            Request::builder()
                .method(method)
                .uri(path.parse().unwrap())
                .header("cookie", &cookie)
                .header("x-games-hub-repository", "1")
                .header("content-type", "application/json")
                .header("content-length", body.len())
                .header("x-github-event", "push")
                .header(
                    "x-hub-signature-256",
                    format!("sha256={}", hex::encode(mac.finalize().into_bytes())),
                )
                .body(body),
        )
    };
    let assign = format!("/api/admin/users/{uid}/org-repository");
    let body = json!({"repository":"Fixture/games-21"});
    assert_eq!(call(Method::PUT, &assign, body.clone()).await.status(), 403);
    sqlx::query("UPDATE users SET is_admin=true WHERE id=$1")
        .bind(uid)
        .execute(&db)
        .await
        .unwrap();
    assert_eq!(call(Method::PUT, &assign, body).await.status(), 200);
    let src = format!("/api/my-games/{id}/org-source");
    let selection = json!({"path":"demo/index.html","auto_sync":true});
    assert_eq!(call(Method::POST, &src, selection).await.status(), 204);
    let bundle = || async {
        sqlx::query_scalar::<_, Uuid>("SELECT bundle_id FROM games WHERE id=$1")
            .bind(id)
            .fetch_one(&db)
            .await
            .unwrap()
    };
    let first = bundle().await;
    assert_eq!(
        std::fs::read(state.games_dir().join(first.to_string()).join("js/game.js")).unwrap(),
        b"js"
    );
    let push = |branch: &str| {
        call(
            Method::POST,
            "/api/github/org-webhook",
            json!({"ref":format!("refs/heads/{branch}"),"repository":{"id":42,"default_branch":"main"}}),
        )
    };
    assert_eq!(push("other").await.status(), 202);
    assert!(!process_one(&state).await.unwrap());
    assert_eq!(push("main").await.status(), 202);
    assert!(process_one(&state).await.unwrap());
    assert_eq!(bundle().await, first);
    revision.store(2, Ordering::SeqCst);
    push("main").await;
    assert!(process_one(&state).await.unwrap());
    let second = bundle().await;
    assert_ne!(first, second);
    assert_eq!(
        std::fs::read(
            state
                .games_dir()
                .join(second.to_string())
                .join("index.html")
        )
        .unwrap(),
        b"v2"
    );
    revision.store(3, Ordering::SeqCst);
    push("main").await;
    assert!(process_one(&state).await.unwrap());
    assert_eq!(bundle().await, second);
    let status = call(Method::GET, &src, json!({}))
        .await
        .into_body()
        .into_json::<serde_json::Value>()
        .await
        .unwrap();
    assert!(status["source"]["sync_error"].is_string());
    assert_eq!(
        call(Method::POST, &format!("/rollback/{id}"), json!({}))
            .await
            .status(),
        204
    );
    assert_eq!(bundle().await, first);
    push("main").await;
    assert!(!process_one(&state).await.unwrap());
    assert_eq!(
        call(Method::PATCH, &src, json!({"auto_sync":true}))
            .await
            .status(),
        204
    );
    sqlx::query("UPDATE games SET status='draft' WHERE id=$1")
        .bind(id)
        .execute(&db)
        .await
        .unwrap();
    assert!(!process_one(&state).await.unwrap());
    assert_eq!(
        call(Method::DELETE, "/api/github/org-repository", json!({}))
            .await
            .status(),
        204
    );
    assert!(
        github_games::ensure_publishable(&mut db.acquire().await.unwrap(), first, uid)
            .await
            .is_err()
    );
    let endpoint = "/api/github/org-repository";
    assert_eq!(call(Method::POST, endpoint, json!({})).await.status(), 200);
    assert_eq!(call(Method::POST, endpoint, json!({})).await.status(), 409);
    assert_eq!(call(Method::GET, &assign, json!({})).await.status(), 200);
    server.abort();
}
