//! Short-lived, single-use codes for the native GitHub flow. GitHub tokens
//! never leave the server. Restarting the service invalidates pending codes.
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use poem::{
    Request, Response, handler,
    http::{StatusCode, header},
    web::{Data, Json, cookie::CookieJar},
};
use rand::RngCore;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use url::Url;
use uuid::Uuid;

use crate::{
    auth::{hash_token, new_session},
    error::{AppError, AppResult},
    state::AppState,
};

const LIFETIME: Duration = Duration::from_secs(60);
const CAPACITY: usize = 2048;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Start {
    port: u16,
    state: String,
    code_challenge: String,
}

fn is_hex(s: &str, n: usize) -> bool {
    s.len() == n && s.bytes().all(|c| c.is_ascii_hexdigit())
}

impl Start {
    pub fn validate(&self) -> AppResult<()> {
        if self.port < 1024
            || !is_hex(&self.state, 32)
            || self.code_challenge.len() != 43
            || !URL_SAFE_NO_PAD
                .decode(&self.code_challenge)
                .is_ok_and(|v| v.len() == 32)
        {
            return Err(AppError::bad_request("桌面端授权参数无效"));
        }
        Ok(())
    }

    // Stored alongside the server-generated OAuth state in its HttpOnly cookie.
    pub fn pack(&self) -> String {
        format!("{}.{}.{}", self.port, self.state, self.code_challenge)
    }

    pub fn unpack(s: &str) -> Option<Self> {
        let mut parts = s.split('.');
        let this = Self {
            port: parts.next()?.parse().ok()?,
            state: parts.next()?.to_owned(),
            code_challenge: parts.next()?.to_owned(),
        };
        this.validate().ok()?;
        parts.next().is_none().then_some(this)
    }

    fn redirect(&self, field: &str, value: &str) -> Response {
        // Accept only a port. Never take a scheme, host or path from the caller.
        let mut target = Url::parse("http://127.0.0.1/oauth/github").expect("constant loopback");
        target.set_port(Some(self.port)).expect("valid HTTP port");
        target
            .query_pairs_mut()
            .append_pair("state", &self.state)
            .append_pair(field, value);
        Response::builder()
            .status(StatusCode::FOUND)
            .header(header::LOCATION, target.as_str())
            .header(header::REFERRER_POLICY, "no-referrer")
            .header(header::CACHE_CONTROL, "no-store")
            .finish()
    }
    pub fn failed(&self, reason: &'static str) -> Response {
        self.redirect("error", reason)
    }
}

struct Grant {
    user_id: Uuid,
    github_id: i64,
    challenge: String,
    expires: Instant,
}

#[derive(Default)]
pub struct Codes(Mutex<HashMap<String, Grant>>);

impl Codes {
    pub fn issue(&self, start: &Start, user_id: Uuid, github_id: i64) -> AppResult<Response> {
        let mut bytes = [0; 32];
        rand::thread_rng().fill_bytes(&mut bytes);
        let code = hex::encode(bytes);
        let mut codes = self.0.lock().map_err(AppError::internal)?;
        let now = Instant::now();
        codes.retain(|_, g| g.expires > now);
        if codes.len() >= CAPACITY {
            return Err(AppError::new(StatusCode::SERVICE_UNAVAILABLE, "请稍后重试"));
        }
        codes.insert(
            hash_token(&code),
            Grant {
                user_id,
                github_id,
                challenge: start.code_challenge.clone(),
                expires: now + LIFETIME,
            },
        );
        Ok(start.redirect("code", &code))
    }

    fn take(&self, req: Exchange) -> AppResult<Grant> {
        let invalid = || AppError::unauthorized("桌面授权码无效或已过期");
        if !is_hex(&req.code, 64) || !is_hex(&req.code_verifier, 64) {
            return Err(invalid());
        }
        let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(req.code_verifier.as_bytes()));
        let key = hash_token(&req.code);
        let mut codes = self.0.lock().map_err(AppError::internal)?;
        let grant = codes.get(&key).ok_or_else(invalid)?;
        if grant.expires <= Instant::now() || grant.challenge != challenge {
            return Err(invalid());
        }
        codes.remove(&key).ok_or_else(invalid)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Exchange {
    code: String,
    code_verifier: String,
}

#[handler]
pub async fn exchange(
    Data(state): Data<&AppState>,
    Data(codes): Data<&Arc<Codes>>,
    request: &Request,
    jar: &CookieJar,
    Json(body): Json<Exchange>,
) -> AppResult<Response> {
    if request.headers().contains_key(header::ORIGIN) {
        return Err(AppError::forbidden("请从桌面端完成登录"));
    }
    let grant = codes.take(body)?;
    // Refuse to sign in if the account was unlinked after authorization.
    let mut tx = state.db.begin().await?;
    sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM users WHERE id = $1 AND github_id = $2 FOR UPDATE",
    )
    .bind(grant.user_id)
    .bind(grant.github_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::unauthorized("账号绑定已变更，请重新登录"))?;
    let cookie = new_session(state, &mut *tx, grant.user_id).await?;
    tx.commit().await?;
    jar.add(cookie);
    Ok(Response::builder()
        .status(StatusCode::NO_CONTENT)
        .header(header::CACHE_CONTROL, "no-store")
        .finish())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn example() -> Start {
        Start {
            port: 51515,
            state: "a".repeat(32),
            code_challenge: URL_SAFE_NO_PAD.encode(Sha256::digest("b".repeat(64))),
        }
    }

    #[test]
    fn callback_is_fixed_to_loopback() {
        let start = example();
        let packed = start.pack();
        assert_eq!(Start::unpack(&packed).unwrap().pack(), packed);
        for bad in [
            packed.replace("51515", "80"),
            packed.replace("51515", "evil.test"),
            format!("{packed}.extra"),
            "51515.a.123".into(),
        ] {
            assert!(Start::unpack(&bad).is_none());
        }
        let denied = start.failed("access_denied");
        assert_eq!(denied.headers()[header::CACHE_CONTROL], "no-store");
        assert_eq!(
            denied.headers()[header::LOCATION].to_str().unwrap(),
            format!(
                "http://127.0.0.1:51515/oauth/github?state={}&error=access_denied",
                start.state
            )
        );
    }

    #[test]
    fn code_is_single_use_and_bound_to_the_requesting_client() {
        let start = example();
        let codes = Codes::default();
        let uid = Uuid::new_v4();
        let response = codes.issue(&start, uid, 7).unwrap();
        let target = Url::parse(response.headers()[header::LOCATION].to_str().unwrap()).unwrap();
        let args = target.query_pairs().into_owned().collect::<HashMap<_, _>>();
        assert_eq!(args.len(), 2);
        assert_eq!(args["state"], start.state);
        let redeem = |ch: &str| {
            codes.take(Exchange {
                code: args["code"].clone(),
                code_verifier: ch.repeat(64),
            })
        };
        assert!(redeem("c").is_err());
        let grant = redeem("b").unwrap();
        assert_eq!((grant.user_id, grant.github_id), (uid, 7));
        assert!(redeem("b").is_err());
    }

    #[tokio::test]
    async fn only_the_matching_github_callback_can_report_denial_to_the_app() {
        use poem::{Endpoint, EndpointExt, Route, get, middleware::CookieJarManager};
        let state = AppState {
            db: sqlx::postgres::PgPoolOptions::new()
                .connect_lazy("postgres://localhost/games_hub_test")
                .unwrap(),
            http: reqwest::Client::new(),
            github_games: Arc::new(crate::github_games::GithubGames::new().unwrap()),
            cfg: Arc::new(crate::state::AppConfig {
                data_dir: Default::default(),
                frontend_dir: Default::default(),
                docs_dir: Default::default(),
                cookie_secure: true,
            }),
        };
        let codes = Arc::new(Codes::default());
        let app = Route::new()
            .at("/callback", get(crate::oauth::github_callback))
            .with(CookieJarManager::new())
            .data(state)
            .data(codes.clone());
        let start = example();
        let cookie = format!("gh_oauth_state=expected:verifier:desktop:{}", start.pack());
        for (returned, expected) in [
            ("mismatch", "/?auth_error="),
            ("expected", "http://127.0.0.1:51515/oauth/github?"),
        ] {
            let req = Request::builder()
                .uri(
                    format!("/callback?error=access_denied&state={returned}")
                        .parse()
                        .unwrap(),
                )
                .header(header::COOKIE, cookie.as_str())
                .finish();
            let reply = app.call(req).await.unwrap();
            let location = reply.headers()[header::LOCATION].to_str().unwrap();
            assert!(location.starts_with(expected));
            if returned == "expected" {
                assert!(location.contains(&format!("state={}&error=access_denied", start.state)));
            }
            assert!(codes.0.lock().unwrap().is_empty());
        }
    }

    #[test]
    fn expired_code_rejected() {
        let codes = Codes::default();
        let code = "a".repeat(64);
        codes.0.lock().unwrap().insert(
            hash_token(&code),
            Grant {
                user_id: Uuid::nil(),
                github_id: 1,
                expires: Instant::now(),
                challenge: example().code_challenge,
            },
        );
        assert!(
            codes
                .take(Exchange {
                    code,
                    code_verifier: "b".repeat(64)
                })
                .is_err()
        );
    }
}
