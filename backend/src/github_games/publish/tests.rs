use super::*;
use crate::{github_games::GithubGames, state::AppConfig};
use poem::{IntoResponse, Server, endpoint::make, http::StatusCode, listener::TcpAcceptor};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs,
    sync::{Arc, Mutex},
};

#[derive(Default)]
struct Mock {
    draft: Option<Value>,
    assets: Vec<Value>,
    uploads: Vec<String>,
    published: usize,
}

impl Mock {
    fn respond(&mut self, method: &str, path: &str, body: &[u8]) -> (u16, Value) {
        let prefix = "/repos/studio/pixel/releases";
        match (method, path.strip_prefix(prefix).unwrap_or(path)) {
            ("GET", "/repositories/42") => (
                200,
                json!({
                    "id":42, "owner":{"id":99,"type":"Organization"},
                    "full_name":"studio/pixel", "visibility":"private"
                }),
            ),
            ("GET", p) if p.starts_with("/tags/hub-") => (404, json!({})),
            ("GET", "?per_page=100&page=1") => (200, json!([])),
            ("POST", "") => {
                assert!(self.draft.is_none());
                let mut draft = serde_json::from_slice::<Value>(body).unwrap();
                assert_eq!(draft["draft"], true);
                assert_eq!(draft["name"], "Game");
                draft["id"] = json!(123);
                self.draft = Some(draft.clone());
                (201, draft)
            }
            ("GET", "/123") => (200, self.draft.clone().unwrap()),
            ("GET", "/123/assets?per_page=100&page=1") => (200, json!(self.assets)),
            ("POST", p) if p.starts_with("/123/assets?name=") => {
                let name = p.strip_prefix("/123/assets?name=").unwrap();
                self.uploads.push(name.to_string());
                if name == "game.exe" && self.uploads.len() == 2 {
                    return (503, json!({}));
                }
                match name {
                    "game.zip" => {
                        let mut zip = zip::ZipArchive::new(std::io::Cursor::new(body)).unwrap();
                        assert_eq!(zip.len(), 1);
                        assert!(zip.by_name("index.html").is_ok());
                    }
                    "game.apk" => assert_eq!(body, b"apk"),
                    "game.exe" => assert_eq!(body, b"exe"),
                    _ => panic!("unexpected asset"),
                }
                let asset = json!({"id":self.assets.len()+1,"name":name,"state":"uploaded",
                    "size":body.len(),"digest":format!("sha256:{}",hex::encode(Sha256::digest(body)))});
                self.assets.push(asset.clone());
                (201, asset)
            }
            ("PATCH", "/123") => {
                assert_eq!(self.assets.len(), 3);
                assert_eq!(
                    serde_json::from_slice::<Value>(body).unwrap(),
                    json!({"draft":false})
                );
                self.published += 1;
                let release = self.draft.as_mut().unwrap();
                release["draft"] = json!(false);
                (200, release.clone())
            }
            _ => panic!("unexpected request {method} {path}"),
        }
    }
}

#[sqlx::test(migrations = "./migrations")]
#[ignore = "requires a local PostgreSQL DATABASE_URL"]
async fn publishes_server_build_resumes_failed_asset_and_skips_superseded_versions(db: PgPool) {
    let mock = Arc::new(Mutex::new(Mock::default()));
    let response = mock.clone();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let server = Server::new_with_acceptor(TcpAcceptor::from_tokio(listener).unwrap());
    let endpoint = make(move |mut req| {
        let mock = response.clone();
        async move {
            assert_eq!(req.headers()["authorization"], "Bearer synthetic");
            let bytes = req.take_body().into_vec().await.unwrap();
            let (code, body) = mock.lock().unwrap().respond(
                req.method().as_str(),
                req.uri().path_and_query().unwrap().as_str(),
                &bytes,
            );
            (StatusCode::from_u16(code).unwrap(), Json(body)).into_response()
        }
    });
    let task = tokio::spawn(server.run(endpoint));
    let storage = tempfile::tempdir().unwrap();
    let games = GithubGames {
        organization: Some(Organization::for_test(
            "studio".into(),
            "synthetic".into(),
            url,
        )),
        ..Default::default()
    };
    let state = AppState {
        db: db.clone(),
        github_games: Arc::new(games),
        http: reqwest::Client::new(),
        cfg: Arc::new(AppConfig {
            data_dir: storage.path().into(),
            docs_dir: Default::default(),
            frontend_dir: Default::default(),
            cookie_secure: false,
        }),
    };
    let org = state.github_games.organization.as_ref().unwrap();
    let author = Uuid::new_v4();
    let id = Uuid::new_v4();
    let windows = Uuid::new_v4();
    let exe = format!("{}.exe", hex::encode(Sha256::digest(b"exe")));
    let main = state.games_dir().join(id.to_string());
    let native = state.games_dir().join(windows.to_string());
    let media = storage.path().join("showcase");
    for folder in [&main, &native, &media] {
        fs::create_dir_all(folder).unwrap();
    }
    fs::write(main.join("index.html"), b"game").unwrap();
    fs::write(native.join(&exe), b"exe").unwrap();
    fs::write(media.join("media-test.apk"), b"apk").unwrap();
    sqlx::query(
        "INSERT INTO users (id,username,display_name,github_id,github_login)
          VALUES ($1,'pixel','Pixel',21,'creator')",
    )
    .bind(author)
    .execute(&db)
    .await
    .unwrap();
    sqlx::query("INSERT INTO github_game_repositories (user_id,maintainer_id,full_name,repo_id,org_id,phase)
        VALUES ($1,21,'studio/pixel',42,99,'restricted')")
        .bind(author).execute(&db).await.unwrap();
    sqlx::query("INSERT INTO games (id,bundle_id,author_id,title,slug,status,kind,
           windows_bundle_id,windows_entry_file,windows_size_bytes,showcase)
           VALUES ($1,$1,$2,'Game','game','draft','single_html',$3,$4,3,$5)")
        .bind(id).bind(author).bind(windows).bind(&exe)
        .bind(json!({"android":{"file":"media-test.apk","size":3,"sha256":hex::encode(Sha256::digest(b"apk"))}}))
        .execute(&db).await.unwrap();
    for change in [
        "UPDATE games SET status='draft'",
        "UPDATE games SET status='published',space_tags=ARRAY['restricted']",
    ] {
        sqlx::query(change).execute(&db).await.unwrap();
        discover(&db).await.unwrap();
        assert!(claim(&db).await.unwrap().is_none());
        assert_eq!(
            summary(&state, author, id).await.unwrap().status,
            "inactive"
        );
    }
    sqlx::query("UPDATE games SET space_tags=ARRAY['normal']")
        .execute(&db)
        .await
        .unwrap();
    discover(&db).await.unwrap();
    assert_eq!(summary(&state, author, id).await.unwrap().status, "pending");
    assert!(process_one(&state, org).await.unwrap());
    assert_eq!(
        summary(&state, author, id).await.unwrap().status,
        "retrying"
    );
    assert_eq!(mock.lock().unwrap().uploads, ["game.zip", "game.exe"]);
    assert_eq!(mock.lock().unwrap().published, 0);
    assert!(!process_one(&state, org).await.unwrap());
    assert_eq!(fs::read(main.join("index.html")).unwrap(), b"game");
    assert_eq!(
        sqlx::query_scalar::<_, String>("SELECT status FROM games")
            .fetch_one(&db)
            .await
            .unwrap(),
        "published"
    );

    // Simulate the durable retry timer expiring after a restart.
    sqlx::query("UPDATE github_game_publications SET next_attempt_at=NOW()")
        .execute(&db)
        .await
        .unwrap();
    discover(&db).await.unwrap();
    assert!(process_one(&state, org).await.unwrap());
    assert_eq!(
        mock.lock().unwrap().uploads,
        ["game.zip", "game.exe", "game.exe", "game.apk"]
    );
    assert_eq!(mock.lock().unwrap().published, 1);
    let info = summary(&state, author, id).await.unwrap();
    assert_eq!(info.status, "published");
    assert!(info.release_url.is_none());
    assert!(summary(&state, Uuid::new_v4(), id).await.is_err());
    sqlx::query("UPDATE github_game_repositories SET phase='ready'")
        .execute(&db)
        .await
        .unwrap();
    assert!(
        summary(&state, author, id)
            .await
            .unwrap()
            .release_url
            .unwrap()
            .starts_with("https://github.com/studio/pixel/releases/tag/hub-")
    );
    sqlx::query("UPDATE games SET title='new title'")
        .execute(&db)
        .await
        .unwrap();
    discover(&db).await.unwrap();
    assert!(claim(&db).await.unwrap().is_none());
    sqlx::query("UPDATE games SET showcase='{}'")
        .execute(&db)
        .await
        .unwrap();
    discover(&db).await.unwrap();
    let job = claim(&db).await.unwrap().unwrap();
    assert!(current(&db, job.claim_id).await.unwrap());
    assert!(claim(&db).await.unwrap().is_none());
    sqlx::query("UPDATE games SET status='draft'")
        .execute(&db)
        .await
        .unwrap();
    assert!(!current(&db, job.claim_id).await.unwrap());
    task.abort();
}
