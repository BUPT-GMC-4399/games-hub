//! Package the validated server copy, never the original upload or player data.
use std::{
    fs::{self, File},
    io::{self, BufWriter, Seek, Write},
    path::{Path, PathBuf},
};

use anyhow::{Result, ensure};
use sha2::{Digest, Sha256};
use sqlx::FromRow;
use uuid::Uuid;
use zip::{ZipWriter, write::SimpleFileOptions};

#[derive(FromRow)]
pub(super) struct Build {
    bundle_id: Uuid,
    kind: String,
    entry_file: String,
    windows_bundle_id: Option<Uuid>,
    windows_entry_file: Option<String>,
    apk_file: Option<String>,
    apk_hash: Option<String>,
}

pub(super) struct Asset {
    pub name: &'static str,
    pub file: File,
    pub sha256: String,
}

impl Asset {
    fn checked(name: &'static str, mut file: File, expected: Option<&str>) -> Result<Self> {
        file.rewind()?;
        let mut sha = Sha256::new();
        ensure!(io::copy(&mut file, &mut sha)? > 0, "empty file");
        let sha256 = hex::encode(sha.finalize());
        ensure!(expected.is_none_or(|v| v == sha256), "unexpected digest");
        file.rewind()?;
        Ok(Self { name, file, sha256 })
    }
}

fn regular_file(dir: &Path, name: &str) -> Result<File> {
    ensure!(super::valid_repo_component(name, 255), "invalid file");
    let path = dir.join(name);
    ensure!(
        dir.symlink_metadata()?.is_dir() && path.symlink_metadata()?.is_file(),
        "not a regular file"
    );
    Ok(File::open(path)?)
}

fn executable(dir: &Path, name: &str) -> Result<Asset> {
    let digest = name
        .strip_suffix(".exe")
        .ok_or_else(|| anyhow::anyhow!("not an EXE"))?;
    Asset::checked("game.exe", regular_file(dir, name)?, Some(digest))
}

fn web_bundle(root: &Path, entry: &str, temp_dir: &Path) -> Result<Asset> {
    ensure!(root.symlink_metadata()?.is_dir(), "missing build");
    let mut stack = vec![PathBuf::new()];
    let mut files = Vec::new();
    while let Some(dir) = stack.pop() {
        for item in fs::read_dir(root.join(&dir))? {
            let item = item?;
            let kind = item.file_type()?;
            let relative = dir.join(item.file_name());
            if kind.is_dir() {
                stack.push(relative);
            } else {
                ensure!(kind.is_file(), "unexpected link or device");
                files.push(relative);
            }
        }
    }
    ensure!(
        files.iter().any(|p| p == Path::new(entry)),
        "missing entry point"
    );
    // Stable bytes allow retrying a completed upload whose response was lost.
    files.sort_unstable();
    let mut zip = ZipWriter::new(BufWriter::new(tempfile::tempfile_in(temp_dir)?));
    let options = SimpleFileOptions::default()
        .last_modified_time(zip::DateTime::default())
        .compression_method(zip::CompressionMethod::Deflated);
    for path in files {
        zip.start_file_from_path(&path, options)?;
        io::copy(&mut File::open(root.join(path))?, &mut zip)?;
    }
    let mut output = zip.finish()?;
    output.flush()?;
    Asset::checked("game.zip", output.into_inner()?, None)
}

impl Build {
    pub(super) fn assets(self, data: &Path) -> Result<Vec<Asset>> {
        let games = data.join("games");
        let main = games.join(self.bundle_id.to_string());
        let mut assets = vec![match self.kind.as_str() {
            "single_html" | "zip_bundle" => web_bundle(&main, &self.entry_file, data)?,
            "windows_exe" => executable(&main, &self.entry_file)?,
            _ => anyhow::bail!("unsupported bundle"),
        }];
        if let Some(id) = self.windows_bundle_id {
            let name = self.windows_entry_file.as_deref().unwrap_or_default();
            assets.push(executable(&games.join(id.to_string()), name)?);
        }
        if let Some(name) = self.apk_file {
            ensure!(
                name.ends_with(".apk") && self.apk_hash.is_some(),
                "invalid APK"
            );
            assets.push(Asset::checked(
                "game.apk",
                regular_file(&data.join("showcase"), &name)?,
                self.apk_hash.as_deref(),
            )?);
        }
        Ok(assets)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_packages_the_selected_build_and_downloads() {
        let data = tempfile::tempdir().unwrap();
        let bundle_id = Uuid::new_v4();
        let windows_id = Uuid::new_v4();
        let main = data.path().join("games").join(bundle_id.to_string());
        let windows = data.path().join("games").join(windows_id.to_string());
        let media = data.path().join("showcase");
        fs::create_dir_all(main.join("js")).unwrap();
        fs::create_dir_all(&windows).unwrap();
        fs::create_dir_all(&media).unwrap();
        fs::write(main.join("index.html"), "web").unwrap();
        fs::write(main.join("js/start.js"), "game()").unwrap();
        let exe = format!("{}.exe", hex::encode(Sha256::digest(b"exe")));
        fs::write(windows.join(&exe), "exe").unwrap();
        fs::write(media.join("media-app.apk"), "apk").unwrap();
        fs::write(media.join("unrelated.apk"), "other").unwrap();
        let build = || Build {
            bundle_id,
            kind: "zip_bundle".into(),
            entry_file: "index.html".into(),
            windows_bundle_id: Some(windows_id),
            windows_entry_file: Some(exe.clone()),
            apk_file: Some("media-app.apk".into()),
            apk_hash: Some(hex::encode(Sha256::digest(b"apk"))),
        };
        let assets = build().assets(data.path()).unwrap();
        assert_eq!(
            assets.iter().map(|a| a.name).collect::<Vec<_>>(),
            ["game.zip", "game.exe", "game.apk"]
        );
        assert_eq!(
            assets[0].sha256,
            build().assets(data.path()).unwrap()[0].sha256
        );
        let mut archive = zip::ZipArchive::new(&assets[0].file).unwrap();
        assert_eq!(archive.len(), 2);
        assert!(archive.by_name("index.html").is_ok());
        assert!(archive.by_name("js/start.js").is_ok());
        fs::write(media.join("media-app.apk"), "changed").unwrap();
        assert!(build().assets(data.path()).is_err());
        assert!(regular_file(&media, "../other.apk").is_err());
    }
}
