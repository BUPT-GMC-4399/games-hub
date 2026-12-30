mod releases;

use std::time::Duration;

use reqwest::{
    Client, Method, RequestBuilder, Response, StatusCode,
    header::{ACCEPT, AUTHORIZATION, HeaderMap, HeaderValue, LINK},
    redirect::Policy,
};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::json;
use url::Url;

use super::{GITHUB_API, GithubRepo, valid_repo_component};

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Error {
    Conflict,
    Missing,
    Failed,
}

// This client carries the organization credential. Never share it with asset downloads.
pub(super) struct Organization {
    pub(super) name: String,
    client: Client,
    api: Url,
    uploads: Url,
}

#[derive(Debug, Deserialize)]
pub(super) struct RemoteRelease {
    pub(super) id: i64,
    pub(super) draft: bool,
    tag_name: String,
}

#[derive(Deserialize)]
struct Account {
    id: i64,
    login: String,
    #[serde(rename = "type")]
    kind: String,
}

#[derive(Deserialize)]
struct Invitation {
    id: i64,
    invitee: Option<Identity>,
    // GitHub lists open invitations. Some responses also explicitly flag expiry.
    #[serde(default)]
    expired: bool,
}

impl Invitation {
    fn check_recipient(&self, user_id: i64) -> Result<(), Error> {
        let invitee = self.invitee.as_ref().ok_or(Error::Failed)?;
        if invitee.id != user_id {
            return Err(Error::Conflict);
        }
        Ok(())
    }
}

#[derive(Deserialize)]
struct Access {
    user: Identity,
    role_name: String,
}

#[derive(Deserialize)]
struct Membership {
    user: Identity,
    state: String,
}

#[derive(Deserialize)]
struct Identity {
    id: i64,
}

fn valid_name(name: &str, max: usize) -> bool {
    (1..=max).contains(&name.len())
        && name
            .bytes()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, b'-' | b'_'))
}

fn id_segment(id: i64) -> Result<String, Error> {
    (id > 0).then(|| id.to_string()).ok_or(Error::Failed)
}

async fn send(request: RequestBuilder) -> Result<Response, Error> {
    let response = request.send().await.map_err(|_| Error::Failed)?;
    if response.status() == StatusCode::NOT_FOUND {
        return Err(Error::Missing);
    }
    Ok(response)
}

async fn decode<T: DeserializeOwned>(response: Response, expected: StatusCode) -> Result<T, Error> {
    if response.status() != expected {
        return Err(Error::Failed);
    }
    response.json().await.map_err(|_| Error::Failed)
}

impl Organization {
    pub(super) fn new(name: String, token: String) -> anyhow::Result<Self> {
        anyhow::ensure!(valid_name(&name, 39), "invalid GitHub organization");
        anyhow::ensure!(
            !token.is_empty() && token.bytes().all(|c| c.is_ascii_graphic()),
            "invalid GitHub organization credential"
        );
        let mut authorization = HeaderValue::from_str(&format!("Bearer {token}"))?;
        authorization.set_sensitive(true);
        let mut headers = HeaderMap::new();
        headers.insert(AUTHORIZATION, authorization);
        headers.insert(
            ACCEPT,
            HeaderValue::from_static("application/vnd.github+json"),
        );
        headers.insert(
            "x-github-api-version",
            HeaderValue::from_static("2026-03-10"),
        );
        let client = Client::builder()
            .user_agent("BUPT-GMC-4399/games-hub")
            .default_headers(headers)
            .redirect(Policy::none())
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(15))
            .build()?;
        Ok(Self {
            name,
            client,
            api: Url::parse(GITHUB_API)?,
            uploads: Url::parse("https://uploads.github.com/")?,
        })
    }

    #[cfg(test)]
    pub(super) fn for_test(name: String, token: String, api: String) -> Self {
        let mut org = Self::new(name, token).unwrap();
        let url = Url::parse(&api).unwrap();
        assert!(matches!(
            url.host_str(),
            Some("127.0.0.1" | "[::1]" | "localhost")
        ));
        org.uploads = url.clone();
        org.api = url;
        org
    }

    fn request(&self, method: Method, segments: &[&str]) -> RequestBuilder {
        self.request_at(&self.api, method, segments)
    }

    fn request_at(&self, base: &Url, method: Method, segments: &[&str]) -> RequestBuilder {
        let mut url = base.clone();
        url.path_segments_mut()
            .expect("GitHub API base URL")
            .pop_if_empty()
            .extend(segments);
        self.client.request(method, url)
    }

    pub(super) async fn create(&self, name: &str) -> Result<GithubRepo, Error> {
        if !valid_name(name, 100) {
            return Err(Error::Failed);
        }
        let request = self
            .request(Method::POST, &["orgs", &self.name, "repos"])
            .json(&json!({"name": name, "visibility": "private", "auto_init": true}));
        let response = send(request).await?;
        if response.status() == StatusCode::UNPROCESSABLE_ENTITY {
            // Never use an existing repository by name, even on retry.
            return Err(Error::Conflict);
        }
        let repo: GithubRepo = decode(response, StatusCode::CREATED).await?;
        if repo.id <= 0
            || repo.owner.id <= 0
            || repo.owner.kind != "Organization"
            || repo.visibility != "private"
            || !repo
                .full_name
                .eq_ignore_ascii_case(&format!("{}/{name}", self.name))
        {
            return Err(Error::Failed);
        }
        Ok(repo)
    }

    pub(super) async fn repository(&self, id: i64) -> Result<GithubRepo, Error> {
        let request = self.request(Method::GET, &["repositories", &id_segment(id)?]);
        let repo: GithubRepo = decode(send(request).await?, StatusCode::OK).await?;
        if repo.id != id {
            return Err(Error::Failed);
        }
        Ok(repo)
    }

    pub(super) async fn login(&self, id: i64) -> Result<String, Error> {
        let request = self.request(Method::GET, &["user", &id_segment(id)?]);
        let user: Account = decode(send(request).await?, StatusCode::OK).await?;
        if user.id != id || user.kind != "User" || !valid_name(&user.login, 39) {
            return Err(Error::Failed);
        }
        Ok(user.login)
    }

    pub(super) async fn is_member(&self, login: &str, user_id: i64) -> Result<bool, Error> {
        if user_id <= 0 || !valid_name(login, 39) {
            return Err(Error::Failed);
        }
        let request = self.request(Method::GET, &["orgs", &self.name, "memberships", login]);
        let response = match send(request).await {
            Err(Error::Missing) => return Ok(false),
            result => result?,
        };
        let membership: Membership = decode(response, StatusCode::OK).await?;
        if membership.user.id != user_id {
            return Err(Error::Conflict);
        }
        match membership.state.as_str() {
            "active" => Ok(true),
            "pending" => Ok(false),
            _ => Err(Error::Failed),
        }
    }

    fn collaborator(
        &self,
        method: Method,
        name: &str,
        login: &str,
    ) -> Result<RequestBuilder, Error> {
        let valid_repo = if method == Method::DELETE {
            // The original repository may have been renamed before unlinking.
            valid_repo_component(name, 100)
        } else {
            valid_name(name, 100)
        };
        if !valid_repo || !valid_name(login, 39) {
            return Err(Error::Failed);
        }
        let mut path = vec!["repos", &self.name, name, "collaborators", login];
        if method == Method::GET {
            path.push("permission");
        }
        Ok(self.request(method, &path))
    }

    pub(super) async fn grant(
        &self,
        name: &str,
        login: &str,
        user_id: i64,
    ) -> Result<Option<i64>, Error> {
        if user_id <= 0 {
            return Err(Error::Failed);
        }
        let request = self
            .collaborator(Method::PUT, name, login)?
            .json(&json!({"permission": "maintain"}));
        let response = send(request).await?;
        if response.status() == StatusCode::NO_CONTENT {
            return Ok(None);
        }
        let invite: Invitation = decode(response, StatusCode::CREATED).await?;
        if invite.id <= 0 || invite.expired {
            return Err(Error::Failed);
        }
        invite.check_recipient(user_id)?;
        Ok(Some(invite.id))
    }

    pub(super) async fn pending_invitation(
        &self,
        name: &str,
        invitation_id: Option<i64>,
        user_id: i64,
    ) -> Result<Option<i64>, Error> {
        if !valid_repo_component(name, 100) || user_id <= 0 {
            return Err(Error::Failed);
        }
        let invitation = self
            .find_item(
                &["repos", &self.name, name, "invitations"],
                10,
                |i: &Invitation| match invitation_id {
                    Some(id) => i.id == id,
                    None => !i.expired && i.invitee.as_ref().is_some_and(|user| user.id == user_id),
                },
            )
            .await?;
        let Some(invite) = invitation else {
            return Ok(None);
        };
        invite.check_recipient(user_id)?;
        if invite.id <= 0 {
            return Err(Error::Failed);
        }
        Ok((!invite.expired).then_some(invite.id))
    }

    async fn find_item<T: DeserializeOwned>(
        &self,
        segments: &[&str],
        max_pages: usize,
        matches: impl Fn(&T) -> bool,
    ) -> Result<Option<T>, Error> {
        const PER_PAGE: usize = 100;
        // Bound work per reconciliation. Never send the credential to a Link URL.
        for page in 1..=max_pages {
            let request = self
                .request(Method::GET, segments)
                .query(&[("per_page", PER_PAGE), ("page", page)]);
            let response = send(request).await?;
            let mut next = false;
            for header in response.headers().get_all(LINK) {
                for link in header.to_str().map_err(|_| Error::Failed)?.split(',') {
                    let (_, rel) = link.split_once(">;").ok_or(Error::Failed)?;
                    match rel.trim() {
                        "rel=\"next\"" => next = true,
                        "rel=\"first\"" | "rel=\"last\"" | "rel=\"prev\"" => {}
                        _ => return Err(Error::Failed),
                    }
                }
            }
            let items: Vec<T> = decode(response, StatusCode::OK).await?;
            let last_page = !next && items.len() < PER_PAGE;
            if let Some(item) = items.into_iter().find(&matches) {
                return Ok(Some(item));
            }
            if last_page {
                return Ok(None);
            }
        }
        Err(Error::Failed)
    }

    pub(super) async fn has_access(&self, name: &str, login: &str, id: i64) -> Result<bool, Error> {
        if id <= 0 {
            return Err(Error::Failed);
        }
        let response = match send(self.collaborator(Method::GET, name, login)?).await {
            Err(Error::Missing) => return Ok(false),
            result => result?,
        };
        let access: Access = decode(response, StatusCode::OK).await?;
        if access.user.id != id {
            return Err(Error::Conflict);
        }
        // GitHub maps maintain to write in the legacy permission field.
        Ok(matches!(access.role_name.as_str(), "maintain" | "admin"))
    }

    pub(super) async fn revoke(
        &self,
        name: &str,
        login: &str,
        invitation: Option<i64>,
    ) -> Result<(), Error> {
        let collaborator = self.collaborator(Method::DELETE, name, login)?;
        if let Some(id) = invitation {
            let request = self.request(
                Method::DELETE,
                &["repos", &self.name, name, "invitations", &id_segment(id)?],
            );
            match send(request).await {
                Ok(response) if response.status() == StatusCode::NO_CONTENT => return Ok(()),
                // The invitation may already have been accepted.
                Err(Error::Missing) => {}
                _ => return Err(Error::Failed),
            }
        }
        // A 404 can also mean the service lost access. Only 204 confirms removal.
        if send(collaborator).await?.status() != StatusCode::NO_CONTENT {
            return Err(Error::Failed);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn path_components_reject_escapes_and_preserve_site_usernames() {
        assert!(valid_name("pixel_lab-3", 100));
        for name in [
            "", ".", "..", "hub/game", "a%2fb", "a?b", "a#b", "a\\b", "a b",
        ] {
            assert!(!valid_name(name, 100));
        }
        assert!(!valid_name(&"x".repeat(40), 39));
        assert_eq!(id_segment(-1), Err(Error::Failed));
        assert_eq!(id_segment(0), Err(Error::Failed));
    }
}
