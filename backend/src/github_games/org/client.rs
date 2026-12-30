use std::{
    path::Path,
    time::{Duration, Instant},
};

use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as BASE64};
use chrono::Utc;
use reqwest::{Method, RequestBuilder, Response};
use ring::{
    rand::SystemRandom,
    signature::{RSA_PKCS1_SHA256, RsaKeyPair},
};
use rustls_pki_types::{PrivateKeyDer, pem::PemObject};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::json;
use tokio::sync::Mutex;
use url::Url;

use super::super::{GITHUB_API, github_unavailable, valid_repo_component};
use crate::error::{AppError, AppResult};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Config {
    organization: String,
    app_id: u64,
    installation_id: u64,
    webhook_secret: String,
}

struct App {
    config: Config,
    key: RsaKeyPair,
    cached: Mutex<Option<(Instant, String)>>,
}

impl App {
    fn jwt(&self) -> AppResult<String> {
        let now = Utc::now().timestamp();
        let claims = json!({"iat":now-60, "exp":now+540,"iss":self.config.app_id.to_string()});
        let payload = format!(
            "{}.{}",
            BASE64.encode(br#"{"alg":"RS256","typ":"JWT"}"#),
            BASE64.encode(claims.to_string())
        );
        let mut signature = vec![0; self.key.public().modulus_len()];
        self.key
            .sign(
                &RSA_PKCS1_SHA256,
                &SystemRandom::new(),
                payload.as_bytes(),
                &mut signature,
            )
            .map_err(|_| github_unavailable())?;
        Ok(format!("{payload}.{}", BASE64.encode(signature)))
    }

    async fn token(&self, client: &reqwest::Client) -> AppResult<String> {
        #[derive(Deserialize)]
        struct Token {
            token: String,
        }
        let mut cache = self.cached.lock().await;
        if let Some((at, token)) = &*cache
            && at.elapsed() < Duration::from_secs(50 * 60)
        {
            return Ok(token.clone());
        }
        let url = format!(
            "{GITHUB_API}app/installations/{}/access_tokens",
            self.config.installation_id
        );
        let token = send(client.post(url).bearer_auth(self.jwt()?))
            .await?
            .json::<Token>()
            .await
            .map_err(|_| github_unavailable())?
            .token;
        *cache = Some((Instant::now(), token.clone()));
        Ok(token)
    }
}

pub(crate) struct Client {
    pub(super) organization: String,
    app: Option<App>,
    #[cfg(test)]
    pub(super) mock_api: Option<Url>,
}

impl Default for Client {
    fn default() -> Self {
        Self {
            organization: "BUPT-GMC-4399".into(),
            app: None,
            #[cfg(test)]
            mock_api: None,
        }
    }
}

impl Client {
    pub(crate) fn load(dir: &Path) -> Result<Self> {
        let path = dir.join("github-app.json");
        if !path.try_exists()? {
            return Ok(Self::default());
        }
        let config: Config =
            serde_json::from_slice(&std::fs::read(path)?).context("invalid github-app.json")?;
        ensure!(
            valid_repo_component(&config.organization, 39)
                && config.webhook_secret.len() >= 32
                && config.app_id > 0
                && config.installation_id > 0,
            "invalid GitHub App settings"
        );
        let key = match PrivateKeyDer::from_pem_file(dir.join("github-app.pem"))
            .context("read github-app.pem")?
        {
            PrivateKeyDer::Pkcs1(key) => RsaKeyPair::from_der(key.secret_pkcs1_der()),
            PrivateKeyDer::Pkcs8(key) => RsaKeyPair::from_pkcs8(key.secret_pkcs8_der()),
            _ => anyhow::bail!("expected an RSA private key"),
        }
        .map_err(|_| anyhow::anyhow!("invalid GitHub App private key"))?;
        Ok(Self {
            organization: config.organization.clone(),
            app: Some(App {
                config,
                key,
                cached: Mutex::new(None),
            }),
            #[cfg(test)]
            mock_api: None,
        })
    }

    pub(super) fn secret(&self) -> Option<&[u8]> {
        #[cfg(test)]
        if self.mock_api.is_some() {
            return Some(b"synthetic-webhook-key");
        }
        self.app
            .as_ref()
            .map(|a| a.config.webhook_secret.as_bytes())
    }

    pub(super) async fn api(&self, http: &reqwest::Client) -> AppResult<Api> {
        let base = Url::parse(GITHUB_API).expect("GitHub URL");
        #[cfg(test)]
        let base = self.mock_api.clone().unwrap_or(base);
        let token = match &self.app {
            Some(app) => Some(app.token(http).await?),
            None => None,
        };
        Ok(Api {
            http: http.clone(),
            base,
            token,
        })
    }
}

pub(super) struct Api {
    http: reqwest::Client,
    base: Url,
    token: Option<String>,
}

impl Api {
    pub(super) fn request(&self, method: Method, parts: &[&str]) -> RequestBuilder {
        let mut url = self.base.clone();
        url.path_segments_mut()
            .unwrap()
            .pop_if_empty()
            .extend(parts);
        let request = self.http.request(method, url);
        if let Some(token) = &self.token {
            request.bearer_auth(token)
        } else {
            request
        }
    }
    pub(super) async fn get<T: DeserializeOwned>(&self, parts: &[&str]) -> AppResult<T> {
        send(self.request(Method::GET, parts))
            .await?
            .json()
            .await
            .map_err(|_| github_unavailable())
    }
}

pub(super) async fn send(request: RequestBuilder) -> AppResult<Response> {
    let result = request.send().await.map_err(|_| github_unavailable())?;
    match result.status().as_u16() {
        200..=299 => Ok(result),
        404 => Err(AppError::not_found(
            "找不到仓库或文件，请检查仓库权限、默认分支和游戏入口",
        )),
        409 => Err(AppError::conflict("仓库为空，请先提交游戏文件")),
        422 => Err(AppError::conflict(
            "GitHub 拒绝操作，请检查仓库重名或协作者权限",
        )),
        _ => Err(github_unavailable()),
    }
}
