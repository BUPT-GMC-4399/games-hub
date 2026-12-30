use super::*;
use crate::github_games::{GithubGames, detach_repository};
use serde_json::{Value, json};
use std::sync::Arc;
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::TcpListener,
    task::JoinHandle,
};

type Step = (&'static str, u16, &'static str);
const REPO: &str = r#"{"id":42,"owner":{"id":99,"type":"Organization"},"full_name":"studio/pixel","visibility":"private"}"#;
const CREATE: Step = ("POST /orgs/studio/repos", 201, REPO);
const READ: Step = ("GET /repositories/42", 200, REPO);
const ACCOUNT: Step = (
    "GET /user/21",
    200,
    r#"{"id":21,"login":"current","type":"User"}"#,
);
const MEMBER: Step = (
    "GET /orgs/studio/memberships/current",
    200,
    r#"{"state":"active","user":{"id":21}}"#,
);
const PERMISSION: &str = "GET /repos/studio/pixel/collaborators/current/permission";
const NONE: Step = (PERMISSION, 404, "{}");
const MAINTAIN: Step = (
    PERMISSION,
    200,
    r#"{"role_name":"maintain","user":{"id":21}}"#,
);
const PUT: &str = "PUT /repos/studio/pixel/collaborators/current";
const INVITE: Step = (PUT, 201, r#"{"id":55,"invitee":{"id":21}}"#);
const LIST: &str = "GET /repos/studio/pixel/invitations?per_page=100&page=1";
const NO_INVITES: Step = (LIST, 200, "[]");

// Match the complete exchange, including the absence of a permission write
// when a repository or account does not belong to this assignment.
async fn github(steps: Vec<Step>) -> (Organization, JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move {
        for (expected, code, response) in steps {
            let (socket, _) = tokio::time::timeout(Duration::from_secs(5), listener.accept())
                .await
                .unwrap()
                .unwrap();
            let mut stream = BufReader::new(socket);
            let mut line = String::new();
            stream.read_line(&mut line).await.unwrap();
            assert_eq!(line.trim_end(), format!("{expected} HTTP/1.1"));
            let mut length = 0;
            let mut authenticated = false;
            loop {
                line.clear();
                assert!(stream.read_line(&mut line).await.unwrap() > 0);
                if line == "\r\n" {
                    break;
                }
                let (key, value) = line.split_once(':').unwrap();
                if key.eq_ignore_ascii_case("content-length") {
                    length = value.trim().parse().unwrap();
                }
                if key.eq_ignore_ascii_case("authorization") {
                    authenticated = value.trim() == "Bearer synthetic";
                }
            }
            assert!(authenticated);
            let mut body = vec![0; length];
            stream.read_exact(&mut body).await.unwrap();
            if expected.starts_with("POST ") {
                assert_eq!(
                    serde_json::from_slice::<Value>(&body).unwrap(),
                    json!({"name":"pixel","visibility":"private","auto_init":true})
                );
            } else if expected.starts_with("PUT ") {
                assert_eq!(
                    serde_json::from_slice::<Value>(&body).unwrap(),
                    json!({"permission":"maintain"})
                );
            } else {
                assert!(body.is_empty());
            }
            let reply = format!(
                "HTTP/1.1 {code} Mock\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{response}",
                response.len()
            );
            stream.write_all(reply.as_bytes()).await.unwrap();
        }
    });
    (
        Organization::for_test("studio".into(), "synthetic".into(), url),
        server,
    )
}

fn assignment() -> Assignment {
    Assignment {
        user_id: Uuid::new_v4(),
        username: "pixel".into(),
        github_id: Some(21),
        maintainer_id: 21,
        org_id: Some(99),
        repo_id: Some(42),
        full_name: "studio/pixel".into(),
        phase: "pending".into(),
        access_source: None,
        invitation_id: None,
    }
}

async fn sync(row: &Assignment, steps: Vec<Step>) -> Result<Outcome, Error> {
    let (org, server) = github(steps).await;
    let result = reconcile(row, &org).await;
    server.await.unwrap();
    result
}

#[tokio::test]
async fn uses_site_name_and_oauth_id_and_preserves_inherited_admin() {
    let mut row = assignment();
    row.repo_id = None;
    row.org_id = None;
    assert!(matches!(sync(&row, vec![CREATE]).await, Ok(Outcome::Created(repo)) if repo.id == 42));
    let mut row = assignment();
    row.access_source = Some("granting".into());
    assert!(matches!(
        sync(
            &row,
            vec![READ, ACCOUNT, MEMBER, NONE, NO_INVITES, (PUT, 204, "")]
        )
        .await,
        Ok(Outcome::Ready { managed: true })
    ));
    row.access_source = None;
    let admin = (PERMISSION, 200, r#"{"role_name":"admin","user":{"id":21}}"#);
    assert!(matches!(
        sync(&row, vec![READ, ACCOUNT, MEMBER, admin]).await,
        Ok(Outcome::Ready { managed: false })
    ));
    row.phase = "revoking".into();
    row.access_source = Some("existing".into());
    assert!(matches!(sync(&row, vec![]).await, Ok(Outcome::Detached)));
}

#[tokio::test]
async fn never_adopts_an_existing_name_or_grants_to_a_mismatched_identity() {
    let mut row = assignment();
    row.repo_id = None;
    row.org_id = None;
    assert!(matches!(
        sync(&row, vec![(CREATE.0, 422, "{}")]).await,
        Err(Error::Conflict)
    ));
    let mut row = assignment();
    let wrong = (
        PERMISSION,
        200,
        r#"{"role_name":"maintain","user":{"id":22}}"#,
    );
    assert!(matches!(
        sync(&row, vec![READ, ACCOUNT, MEMBER, wrong]).await,
        Err(Error::Conflict)
    ));
    let moved = (
        READ.0,
        200,
        r#"{"id":42,"owner":{"id":100,"type":"Organization"},"full_name":"studio/pixel","visibility":"private"}"#,
    );
    assert!(matches!(
        sync(&row, vec![moved]).await,
        Err(Error::Conflict)
    ));
    row.phase = "ready".into();
    row.access_source = Some("managed".into());
    assert!(matches!(
        sync(&row, vec![READ, ACCOUNT, MEMBER, NONE]).await,
        Err(Error::Conflict)
    ));
    row.phase = "revoking".into();
    assert!(matches!(
        sync(&row, vec![moved]).await,
        Err(Error::Conflict)
    ));
    let renamed = (
        READ.0,
        200,
        r#"{"id":42,"owner":{"id":99,"type":"Organization"},"full_name":"studio/new.name","visibility":"private"}"#,
    );
    assert!(matches!(
        sync(
            &row,
            vec![
                renamed,
                ACCOUNT,
                (
                    "DELETE /repos/studio/new.name/collaborators/current",
                    204,
                    ""
                )
            ]
        )
        .await,
        Ok(Outcome::Detached)
    ));
}

#[tokio::test]
async fn only_active_members_can_receive_maintain() {
    let mut row = assignment();
    let outside = (MEMBER.0, 404, "{}");
    assert!(matches!(
        sync(&row, vec![READ, ACCOUNT, outside]).await,
        Ok(Outcome::Restricted)
    ));
    let pending = (MEMBER.0, 200, r#"{"state":"pending","user":{"id":21}}"#);
    assert!(matches!(
        sync(&row, vec![READ, ACCOUNT, pending]).await,
        Ok(Outcome::Restricted)
    ));
    row.phase = "ready".into();
    row.access_source = Some("managed".into());
    let revoke = ("DELETE /repos/studio/pixel/collaborators/current", 204, "");
    assert!(matches!(
        sync(&row, vec![READ, ACCOUNT, outside, revoke]).await,
        Ok(Outcome::Restricted)
    ));
}

#[tokio::test]
async fn recreates_missing_repository_but_rejects_public_repositories() {
    let row = assignment();
    let replacement = (
        CREATE.0,
        201,
        r#"{"id":43,"owner":{"id":99,"type":"Organization"},"full_name":"studio/pixel","visibility":"private"}"#,
    );
    assert!(
        matches!(sync(&row,vec![(READ.0,404,"{}"),replacement]).await, Ok(Outcome::Created(repo)) if repo.id == 43)
    );
    let public = (
        READ.0,
        200,
        r#"{"id":42,"owner":{"id":99,"type":"Organization"},"full_name":"studio/pixel","visibility":"public"}"#,
    );
    assert!(matches!(
        sync(&row, vec![public]).await,
        Err(Error::Conflict)
    ));
}

#[tokio::test]
async fn recovers_grants_and_invites_when_the_write_response_is_lost() {
    let mut row = assignment();
    row.access_source = Some("granting".into());
    row.phase = "failed".into();
    let open = (LIST, 200, r#"[{"id":55,"invitee":{"id":21}}]"#);
    assert!(matches!(
        sync(&row, vec![READ, ACCOUNT, MEMBER, MAINTAIN]).await,
        Ok(Outcome::Ready { managed: true })
    ));
    assert!(matches!(
        sync(&row, vec![READ, ACCOUNT, MEMBER, NONE, open]).await,
        Ok(Outcome::Invited(55))
    ));
    row.phase = "revoking".into();
    row.github_id = None;
    let cancel = ("DELETE /repos/studio/pixel/invitations/55", 204, "");
    let remove = ("DELETE /repos/studio/pixel/collaborators/current", 204, "");
    assert!(matches!(
        sync(&row, vec![READ, ACCOUNT, open, cancel]).await,
        Ok(Outcome::Detached)
    ));
    assert!(matches!(
        sync(&row, vec![READ, ACCOUNT, NO_INVITES, MAINTAIN, remove]).await,
        Ok(Outcome::Detached)
    ));
    let missing = (READ.0, 404, "{}");
    assert!(matches!(
        sync(&row, vec![missing]).await,
        Err(Error::Missing)
    ));
    row.github_id = Some(22);
    assert!(matches!(
        sync(&row, vec![missing, (CREATE.0, 422, "{}")]).await,
        Err(Error::Conflict)
    ));
    let new_repo = (
        CREATE.0,
        201,
        r#"{"id":43,"owner":{"id":99,"type":"Organization"},"full_name":"studio/pixel","visibility":"private"}"#,
    );
    assert!(
        matches!(sync(&row,vec![missing,new_repo]).await,Ok(Outcome::Created(repo)) if repo.id==43)
    );
}

#[tokio::test]
async fn distinguishes_pending_expired_and_accepted_invitations() {
    let mut row = assignment();
    row.invitation_id = Some(55);
    row.phase = "invited".into();
    let open = (LIST, 200, r#"[{"id":55,"invitee":{"id":21}}]"#);
    assert!(matches!(
        sync(&row, vec![READ, ACCOUNT, MEMBER, NONE, open]).await,
        Ok(Outcome::Invited(55))
    ));
    assert!(matches!(
        sync(&row, vec![READ, ACCOUNT, MEMBER, NONE, (LIST, 200, "[]")]).await,
        Ok(Outcome::Expired)
    ));
    assert!(matches!(
        sync(&row, vec![READ, ACCOUNT, MEMBER, MAINTAIN]).await,
        Ok(Outcome::Ready { managed: true })
    ));
    row.github_id = None;
    let cancel = ("DELETE /repos/studio/pixel/invitations/55", 204, "");
    assert!(matches!(
        sync(&row, vec![READ, ACCOUNT, cancel]).await,
        Ok(Outcome::Detached)
    ));
}

fn test_state(db: &PgPool, org: Organization) -> AppState {
    let games = GithubGames {
        organization: Some(org),
        ..Default::default()
    };
    AppState {
        db: db.clone(),
        http: reqwest::Client::new(),
        github_games: Arc::new(games),
        cfg: Arc::new(crate::state::AppConfig {
            data_dir: Default::default(),
            frontend_dir: Default::default(),
            docs_dir: Default::default(),
            cookie_secure: false,
        }),
    }
}

#[sqlx::test(migrations = "./migrations")]
#[ignore = "requires a local PostgreSQL DATABASE_URL"]
async fn rejects_personal_bindings_and_retries_without_user_action(db: PgPool) {
    use poem::{
        Endpoint, EndpointExt, Request,
        http::{Method, StatusCode},
        middleware::CookieJarManager,
    };
    let (org, server) = github(vec![
        READ, ACCOUNT, MEMBER, NONE, NO_INVITES, READ, ACCOUNT, MEMBER, NONE, NO_INVITES, INVITE,
    ])
    .await;
    let state = test_state(&db, org);
    let id = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO users (id, username, display_name, github_id, github_login)
        VALUES ($1, 'pixel', 'Pixel', 21, 'current')",
    )
    .bind(id)
    .execute(&db)
    .await
    .unwrap();
    let cookie = crate::auth::new_session(&state, &db, id).await.unwrap();
    let app = repository_endpoint()
        .with(CookieJarManager::new())
        .data(state.clone());
    let request = |method| {
        Request::builder()
            .method(method)
            .header(
                "cookie",
                format!("{}={}", cookie.name(), cookie.value_str()),
            )
            .header("content-type", "application/json")
    };
    let unauthenticated = Request::builder().method(Method::GET).finish();
    assert_eq!(
        app.get_response(unauthenticated).await.status(),
        StatusCode::UNAUTHORIZED
    );
    for method in [Method::PUT, Method::DELETE, Method::POST] {
        let response = app
            .get_response(request(method).body(r#"{"repository":"current/personal"}"#))
            .await;
        assert_eq!(response.status(), StatusCode::METHOD_NOT_ALLOWED);
    }
    let initial = app.get_response(request(Method::GET).finish()).await;
    assert_eq!(
        initial.into_body().into_json::<Value>().await.unwrap()["status"],
        "ineligible"
    );
    sqlx::query("INSERT INTO github_game_repositories (user_id, maintainer_id, repo_id, org_id, full_name, phase)
        VALUES ($1,21,42,99,'studio/pixel','expired')")
        .bind(id).execute(&db).await.unwrap();
    let org = state.github_games.organization.as_ref().unwrap();
    assert!(process_one(&db, org).await.unwrap());
    assert_eq!(
        lookup(&db, id)
            .await
            .unwrap()
            .unwrap()
            .access_source
            .as_deref(),
        Some("granting")
    );
    assert!(process_one(&db, org).await.unwrap());
    let result = app.get_response(request(Method::GET).finish()).await;
    assert_eq!(
        result.into_body().into_json::<Value>().await.unwrap(),
        json!({"status":"invited","full_name":"studio/pixel","available":false})
    );
    server.await.unwrap();
}

#[sqlx::test(migrations = "./migrations")]
#[ignore = "requires a local PostgreSQL DATABASE_URL"]
async fn backfills_drafts_retries_only_the_grant_and_revokes_before_relink(db: PgPool) {
    let (org, server) = github(vec![
        CREATE,
        READ,
        ACCOUNT,
        MEMBER,
        NONE,
        NO_INVITES,
        READ,
        ACCOUNT,
        MEMBER,
        NONE,
        NO_INVITES,
        (PUT, 503, "{}"),
        READ,
        ACCOUNT,
        MEMBER,
        NONE,
        NO_INVITES,
        INVITE,
        READ,
        ACCOUNT,
        MEMBER,
        MAINTAIN,
        READ,
        ACCOUNT,
        ("DELETE /repos/studio/pixel/collaborators/current", 204, ""),
        READ,
        (
            "GET /user/22",
            200,
            r#"{"id":22,"login":"next","type":"User"}"#,
        ),
        (
            "GET /orgs/studio/memberships/next",
            200,
            r#"{"state":"active","user":{"id":22}}"#,
        ),
        (
            "GET /repos/studio/pixel/collaborators/next/permission",
            404,
            "{}",
        ),
        NO_INVITES,
        READ,
        (
            "GET /user/22",
            200,
            r#"{"id":22,"login":"next","type":"User"}"#,
        ),
        (
            "GET /orgs/studio/memberships/next",
            200,
            r#"{"state":"active","user":{"id":22}}"#,
        ),
        (
            "GET /repos/studio/pixel/collaborators/next/permission",
            404,
            "{}",
        ),
        NO_INVITES,
        ("PUT /repos/studio/pixel/collaborators/next", 204, ""),
    ])
    .await;
    let state = test_state(&db, org);
    let org = state.github_games.organization.as_ref().unwrap();
    let id = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO users (id,username,display_name,github_id,github_login)
        VALUES ($1,'pixel','Pixel',NULL,NULL),($2,'reader','Reader',77,'reader')",
    )
    .bind(id)
    .bind(Uuid::new_v4())
    .execute(&db)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO games (id,author_id,slug,title,status,entry_file)
        VALUES ($1,$2,'demo','Demo','draft',NULL),($3,$2,'demo2','Demo 2','draft',NULL)",
    )
    .bind(Uuid::new_v4())
    .bind(id)
    .bind(Uuid::new_v4())
    .execute(&db)
    .await
    .unwrap();
    enqueue(&db, org).await.unwrap();
    assert!(!process_one(&db, org).await.unwrap());
    assert_eq!(status(&state, id, false).await.unwrap().status, "unlinked");
    sqlx::query("UPDATE users SET github_id=21, github_login='stale' WHERE id=$1")
        .bind(id)
        .execute(&db)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO github_personal_repositories (user_id,repo_id,github_owner_id,full_name)
        VALUES ($1,777,21,'stale/personal')",
    )
    .bind(id)
    .execute(&db)
    .await
    .unwrap();
    // Neither the archived personal binding nor an old public import grants
    // permission to publish a private Release to that repository.
    sqlx::query(
        "INSERT INTO github_org_repositories (user_id,github_id,repo_id,full_name,default_branch)
         VALUES ($1,21,888,'studio/games-21','main')",
    )
    .bind(id)
    .execute(&db)
    .await
    .unwrap();
    assert!(lookup(&db, id).await.unwrap().is_none());
    enqueue(&db, org).await.unwrap();
    enqueue(&db, org).await.unwrap();
    assert!(process_one(&db, org).await.unwrap());
    assert!(process_one(&db, org).await.unwrap());
    assert!(process_one(&db, org).await.unwrap());
    let failed = lookup(&db, id).await.unwrap().unwrap();
    assert_eq!(failed.access_source.as_deref(), Some("granting"));
    assert_eq!(failed.phase, "failed");
    assert_eq!(failed.repo_id, Some(42));
    assert_eq!(failed.full_name, "studio/pixel");
    assert!(!process_one(&db, org).await.unwrap());
    for phase in ["invited", "ready"] {
        sqlx::query("UPDATE github_game_repositories SET next_attempt_at=NOW()")
            .execute(&db)
            .await
            .unwrap();
        assert!(process_one(&db, org).await.unwrap());
        let result = status(&state, id, true).await.unwrap();
        assert_eq!(result.status, phase);
        assert_eq!(result.available, phase == "ready");
    }

    let mut tx = db.begin().await.unwrap();
    detach_repository(&mut tx, id).await.unwrap();
    sqlx::query("UPDATE users SET github_id=22, github_login='next' WHERE id=$1")
        .bind(id)
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    enqueue(&db, org).await.unwrap();
    assert!(destination(&db, org, id, 42).await.is_err());
    assert!(process_one(&db, org).await.unwrap());
    assert_eq!(lookup(&db, id).await.unwrap().unwrap().phase, "detached");
    enqueue(&db, org).await.unwrap();
    assert!(process_one(&db, org).await.unwrap());
    assert!(process_one(&db, org).await.unwrap());
    let ready = lookup(&db, id).await.unwrap().unwrap();
    assert_eq!(ready.maintainer_id, 22);
    assert_eq!(ready.phase, "ready");
    assert_eq!(ready.repo_id, Some(42));
    server.await.unwrap();
}
