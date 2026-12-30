use std::{fs::File, time::Duration};

use reqwest::{
    Body, Method, StatusCode,
    header::{CONTENT_LENGTH, CONTENT_TYPE},
};
use serde::Deserialize;
use serde_json::json;
use tokio::io::AsyncSeekExt;
use tokio_util::io::ReaderStream;

use super::{Error, Organization, RemoteRelease, decode, id_segment, send, valid_repo_component};

#[derive(Deserialize)]
struct ReleaseAsset {
    id: i64,
    name: String,
    size: u64,
    state: String,
    digest: Option<String>,
}

impl RemoteRelease {
    fn check(&self, tag: &str, known_id: Option<i64>) -> Result<(), Error> {
        if self.id <= 0 || self.tag_name != tag || known_id.is_some_and(|id| self.id != id) {
            return Err(Error::Conflict);
        }
        Ok(())
    }
}

fn uploaded(asset: &ReleaseAsset, filename: &str, size: u64, digest: &str) -> bool {
    asset.id > 0
        && asset.name == filename
        && asset.state == "uploaded"
        && asset.size == size
        && asset
            .digest
            .as_deref()
            .is_some_and(|s| s.eq_ignore_ascii_case(digest))
}

impl Organization {
    pub(in crate::github_games) async fn prepare_release(
        &self,
        name: &str,
        tag: &str,
        title: &str,
        known_id: Option<i64>,
    ) -> Result<RemoteRelease, Error> {
        if !valid_repo_component(name, 100) || !valid_repo_component(tag, 255) {
            return Err(Error::Failed);
        }
        if let Some(id) = known_id {
            return self.release_by_id(name, tag, id).await;
        }

        let path = ["repos", &self.name, name, "releases"];
        let by_tag = self.request(
            Method::GET,
            &["repos", &self.name, name, "releases", "tags", tag],
        );
        let release: RemoteRelease = match send(by_tag).await {
            Ok(response) => decode(response, StatusCode::OK).await?,
            Err(Error::Missing) => {
                // GitHub's by-tag endpoint only returns published releases. A lost
                // create response can leave a draft before we persist its ID.
                if let Some(existing) = self
                    .find_item(&path, 100, |r: &RemoteRelease| r.tag_name == tag)
                    .await?
                {
                    existing
                } else {
                    let request = self
                        .request(Method::POST, &path)
                        .json(&json!({"tag_name": tag, "name": title, "draft": true}));
                    let created: RemoteRelease =
                        decode(send(request).await?, StatusCode::CREATED).await?;
                    if !created.draft {
                        return Err(Error::Conflict);
                    }
                    created
                }
            }
            Err(error) => return Err(error),
        };
        release.check(tag, None)?;
        Ok(release)
    }

    async fn release_by_id(&self, name: &str, tag: &str, id: i64) -> Result<RemoteRelease, Error> {
        let request = self.request(
            Method::GET,
            &["repos", &self.name, name, "releases", &id_segment(id)?],
        );
        let release: RemoteRelease = decode(send(request).await?, StatusCode::OK).await?;
        release.check(tag, Some(id))?;
        Ok(release)
    }

    pub(in crate::github_games) async fn upload_asset(
        &self,
        name: &str,
        release: &RemoteRelease,
        filename: &str,
        file: File,
        sha256: &str,
    ) -> Result<(), Error> {
        if !valid_repo_component(name, 100)
            || !valid_repo_component(filename, 255)
            || sha256.len() != 64
            || !sha256.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err(Error::Failed);
        }
        let id = id_segment(release.id)?;
        let path = ["repos", &self.name, name, "releases", &id, "assets"];
        let digest = format!("sha256:{sha256}");
        let mut file = tokio::fs::File::from_std(file);
        let metadata = file.metadata().await.map_err(|_| Error::Failed)?;
        let size = metadata.len();
        if !metadata.is_file() || size == 0 {
            return Err(Error::Failed);
        }
        file.rewind().await.map_err(|_| Error::Failed)?;

        let existing = self
            .find_item(&path, 10, |a: &ReleaseAsset| a.name == filename)
            .await?;
        if let Some(asset) = existing {
            if uploaded(&asset, filename, size, &digest) {
                return Ok(());
            }
            // A failed GitHub upload can leave an empty starter. Never replace
            // another uploaded asset, or modify an already published release.
            if !release.draft || asset.state != "starter" || asset.size != 0 {
                return Err(Error::Conflict);
            }
            let delete = self.request(
                Method::DELETE,
                &[
                    "repos",
                    &self.name,
                    name,
                    "releases",
                    "assets",
                    &id_segment(asset.id)?,
                ],
            );
            if send(delete).await?.status() != StatusCode::NO_CONTENT {
                return Err(Error::Failed);
            }
        } else if !release.draft {
            return Err(Error::Conflict);
        }

        // Build the endpoint from the fixed uploads origin, never the response's upload_url.
        let stream = ReaderStream::with_capacity(file, 64 * 1024);
        let request = self
            .request_at(&self.uploads, Method::POST, &path)
            .query(&[("name", filename)])
            .header(CONTENT_TYPE, "application/octet-stream")
            .header(CONTENT_LENGTH, size)
            .timeout(Duration::from_secs(15 * 60))
            .body(Body::wrap_stream(stream));
        let asset: ReleaseAsset = decode(send(request).await?, StatusCode::CREATED).await?;
        if !uploaded(&asset, filename, size, &digest) {
            return Err(Error::Failed);
        }
        Ok(())
    }

    pub(in crate::github_games) async fn publish_release(
        &self,
        name: &str,
        release: &RemoteRelease,
        tag: &str,
    ) -> Result<(), Error> {
        if !valid_repo_component(name, 100) {
            return Err(Error::Failed);
        }
        release.check(tag, None)?;
        // Uploading may take minutes. Re-check the tag before publishing by ID.
        if !release.draft || !self.release_by_id(name, tag, release.id).await?.draft {
            return Ok(());
        }
        let request = self
            .request(
                Method::PATCH,
                &[
                    "repos",
                    &self.name,
                    name,
                    "releases",
                    &id_segment(release.id)?,
                ],
            )
            .json(&json!({"draft": false}));
        let published: RemoteRelease = decode(send(request).await?, StatusCode::OK).await?;
        published.check(tag, Some(release.id))?;
        if published.draft {
            return Err(Error::Failed);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_known_release_must_match_both_tag_and_id() {
        let release = RemoteRelease {
            id: 17,
            draft: true,
            tag_name: "build-a".into(),
        };
        assert_eq!(release.check("build-a", Some(17)), Ok(()));
        assert_eq!(release.check("build-b", Some(17)), Err(Error::Conflict));
        assert_eq!(release.check("build-a", Some(18)), Err(Error::Conflict));
    }

    #[test]
    fn only_a_complete_matching_upload_is_reusable() {
        let digest = format!("sha256:{}", "01".repeat(32));
        let mut asset = ReleaseAsset {
            id: 13,
            name: "build.zip".into(),
            size: 12,
            state: "uploaded".into(),
            digest: Some(digest.clone()),
        };
        assert!(uploaded(&asset, "build.zip", 12, &digest));
        assert!(!uploaded(&asset, "other.zip", 12, &digest));
        assert!(!uploaded(&asset, "build.zip", 11, &digest));
        assert!(!uploaded(
            &asset,
            "build.zip",
            12,
            &format!("sha256:{}", "ab".repeat(32))
        ));
        asset.state = "starter".into();
        assert!(!uploaded(&asset, "build.zip", 12, &digest));
        asset.state = "uploaded".into();
        asset.digest = None;
        assert!(!uploaded(&asset, "build.zip", 12, &digest));
    }
}
