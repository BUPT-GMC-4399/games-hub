use std::{path::Path, time::Duration};

use reqwest::Method;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use tokio::io::AsyncWriteExt;

use super::super::{github_unavailable, repo_name};
use super::{
    Binding,
    client::{Api, send},
};
use crate::{
    error::{AppError, AppResult},
    games::{game_extension, sanitize_rel_path},
    upload_limits::{MIB, check_space, limits},
};

#[derive(Deserialize)]
struct Commit {
    sha: String,
    commit: CommitData,
}
#[derive(Deserialize)]
struct CommitData {
    tree: TreeRef,
}
#[derive(Deserialize)]
struct TreeRef {
    sha: String,
}

#[derive(Deserialize)]
pub(super) struct Tree {
    tree: Vec<Entry>,
    truncated: bool,
}

#[derive(Deserialize)]
struct Entry {
    path: String,
    mode: String,
    sha: String,
    size: Option<u64>,
}

pub(super) struct Snapshot {
    pub commit: String,
    pub digest: String,
    pub size: u64,
    pub entry: String,
    files: Vec<(String, Entry)>,
}

fn safe(path: &str) -> bool {
    !path.contains(['\\', ':'])
        && !path.chars().any(char::is_control)
        && path
            .split('/')
            .all(|part| !part.is_empty() && !part.starts_with('.'))
        && sanitize_rel_path(path).is_some()
}

fn is_html(path: &str) -> bool {
    matches!(game_extension(path).as_str(), "html" | "htm")
}

fn regular(mode: &str) -> bool {
    matches!(mode, "100644" | "100755")
}

fn valid_sha(value: &str) -> bool {
    matches!(value.len(), 40 | 64) && value.bytes().all(|b| b.is_ascii_hexdigit())
}

impl Tree {
    pub fn entries(&self) -> Vec<&str> {
        self.tree
            .iter()
            .filter(|e| regular(&e.mode) && safe(&e.path) && is_html(&e.path))
            .map(|e| e.path.as_str())
            .collect()
    }

    // A top-level HTML is self-contained. A nested index.html owns only its directory.
    pub fn select(self, commit: String, path: &str) -> AppResult<Snapshot> {
        if !safe(path) || !is_html(path) {
            return Err(AppError::bad_request("请选择有效的 HTML 入口"));
        }
        let folder = path
            .rsplit_once('/')
            .filter(|(_, file)| file.eq_ignore_ascii_case("index.html"))
            .map(|(dir, _)| format!("{dir}/"));
        let mut has_entry = false;
        let mut files = Vec::new();
        let mut size = 0u64;
        let mut hash = Sha256::new();
        let mut entry = String::new();
        for file in self.tree {
            let rel = match &folder {
                Some(prefix) => match file.path.strip_prefix(prefix) {
                    Some(rel) => rel.to_string(),
                    None => continue,
                },
                None if file.path == path => "index.html".to_string(),
                None => continue,
            };
            if file.mode == "040000" {
                continue;
            }
            if !regular(&file.mode) || !safe(&rel) || !valid_sha(&file.sha) {
                return Err(AppError::bad_request(
                    "游戏目录中含隐藏文件、不安全路径、符号链接或子模块",
                ));
            }
            let len = file.size.ok_or_else(github_unavailable)?;
            if file.path == path {
                has_entry = true;
                entry = rel.clone();
                if len == 0 {
                    return Err(AppError::bad_request("入口 HTML 不能为空"));
                }
                crate::upload_limits::check_size(len, limits().html_mib)?;
            }
            size = size.saturating_add(len);
            if files.len() >= limits().zip_files || size > (limits().unpacked_mib * MIB) as u64 {
                return Err(AppError::bad_request("游戏目录超过文件数或解压体积上限"));
            }
            hash.update(rel.as_bytes());
            hash.update([0]);
            hash.update(file.sha.as_bytes());
            hash.update([0]);
            files.push((rel, file));
        }
        if !has_entry {
            return Err(AppError::not_found("仓库中已找不到入口 HTML，保留当前版本"));
        }
        Ok(Snapshot {
            commit,
            digest: hex::encode(hash.finalize()),
            size,
            entry,
            files,
        })
    }
}

impl Api {
    pub async fn tree(&self, repo: &Binding) -> AppResult<(String, Tree)> {
        let (org, name) = repo_name(&repo.full_name).ok_or_else(github_unavailable)?;
        let commits: Vec<Commit> = send(
            self.request(Method::GET, &["repos", org, name, "commits"])
                .query(&[("per_page", "1"), ("sha", &repo.default_branch)]),
        )
        .await?
        .json()
        .await
        .map_err(|_| github_unavailable())?;
        let head = commits
            .first()
            .ok_or_else(|| AppError::not_found("默认分支没有提交"))?;
        let tree_sha = &head.commit.tree.sha;
        if !valid_sha(&head.sha) || !valid_sha(tree_sha) {
            return Err(github_unavailable());
        }
        let tree: Tree = send(
            self.request(Method::GET, &["repos", org, name, "git", "trees", tree_sha])
                .query(&[("recursive", "1")]),
        )
        .await?
        .json()
        .await
        .map_err(|_| github_unavailable())?;
        if tree.truncated {
            return Err(AppError::bad_request(
                "GitHub 返回的文件清单不完整，请精简仓库",
            ));
        }
        Ok((head.sha.clone(), tree))
    }
}

impl Snapshot {
    pub fn kind(&self) -> &'static str {
        if self.files.len() == 1 && self.entry == "index.html" {
            "single_html"
        } else {
            "zip_bundle"
        }
    }

    pub async fn download(
        &self,
        api: &Api,
        repo: &Binding,
        dir: &Path,
    ) -> AppResult<tempfile::TempDir> {
        check_space(dir, self.size)?;
        let (org, name) = repo_name(&repo.full_name).ok_or_else(github_unavailable)?;
        // Use the same temporary name convention as the orphan cleanup job.
        let temp = tempfile::Builder::new()
            .prefix(".tmp-")
            .rand_bytes(0)
            .suffix(&uuid::Uuid::new_v4().simple().to_string())
            .tempdir_in(dir)?;
        for (rel, file) in &self.files {
            let dest = temp.path().join(rel);
            tokio::fs::create_dir_all(dest.parent().unwrap()).await?;
            let mut output = tokio::fs::File::create_new(dest).await?;
            let mut response = send(
                api.request(
                    Method::GET,
                    &["repos", org, name, "git", "blobs", &file.sha],
                )
                .header("Accept", "application/vnd.github.raw+json")
                .timeout(Duration::from_secs(180)),
            )
            .await?;
            let mut remaining = file.size.ok_or_else(github_unavailable)?;
            while let Some(chunk) = response.chunk().await.map_err(|_| github_unavailable())? {
                remaining = remaining
                    .checked_sub(chunk.len() as u64)
                    .ok_or_else(github_unavailable)?;
                output.write_all(&chunk).await?;
            }
            if remaining != 0 {
                return Err(github_unavailable());
            }
            output.flush().await?;
        }
        Ok(temp)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture(entries: &[(&str, &str, u64)]) -> Tree {
        Tree {
            truncated: false,
            tree: entries
                .iter()
                .map(|&(path, mode, size)| Entry {
                    mode: mode.into(),
                    path: path.into(),
                    size: Some(size),
                    sha: "a".repeat(40),
                })
                .collect(),
        }
    }

    #[test]
    fn single_and_directory_games_are_isolated() {
        let files = [
            ("a.htm", "100644", 3),
            ("g/index.html", "100644", 4),
            ("g/art/a.png", "100755", 8),
            ("g2/b.html", "100644", 6),
            (".github/x.html", "100644", 9),
        ];
        assert_eq!(
            fixture(&files).entries(),
            ["a.htm", "g/index.html", "g2/b.html"]
        );
        let game = fixture(&files).select("v1".into(), "g/index.html").unwrap();
        assert_eq!(
            (game.size, game.files.len(), game.kind()),
            (12, 2, "zip_bundle")
        );
        assert_eq!(
            game.digest,
            fixture(&files[1..3])
                .select("v2".into(), "g/index.html")
                .unwrap()
                .digest
        );
        let game = fixture(&files).select("v1".into(), "a.htm").unwrap();
        assert_eq!((game.size, game.entry.as_str()), (3, "index.html"));
    }

    #[test]
    fn unsafe_incomplete_or_missing_trees_fail() {
        for invalid in [
            ("g/../x", "100644", 4),
            ("g/s", "120000", 4),
            ("g/s", "160000", 4),
            ("g/a", "100644", u64::MAX),
        ] {
            assert!(
                fixture(&[("g/index.html", "100644", 4), invalid])
                    .select("v1".into(), "g/index.html")
                    .is_err()
            );
        }
        assert!(fixture(&[]).select("v1".into(), "gone.html").is_err());
    }
}
