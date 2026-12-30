//! Optional downloads and media are independent of the playable bundle.
//! A pending upload owns its temporary files until the game transaction commits.
use crate::{
    auth::current_user_opt,
    error::{AppError, AppResult},
    state::AppState,
};
use poem::{
    Body, Request, Response, handler,
    http::{StatusCode, header},
    web::{Data, Field, Path, cookie::CookieJar},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Seek, SeekFrom},
    path::PathBuf,
};
use tempfile::TempPath;
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use uuid::Uuid;

use crate::upload_limits::limits;
const MAX_SHOTS: usize = 8;
const MIB: u64 = 1024 * 1024;
#[derive(Clone, Debug, Serialize, Deserialize)]
struct Asset {
    file: String,
    size: u64,
    sha256: String,
}
#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct Showcase {
    release_version: String,
    release_notes: String,
    requirements: String,
    android: Option<Asset>,
    trailer: Option<Asset>,
    screenshots: Vec<Asset>,
}
impl Showcase {
    fn files(&self) -> impl Iterator<Item = &Asset> {
        self.android
            .iter()
            .chain(self.trailer.iter())
            .chain(self.screenshots.iter())
    }

    pub async fn retire(&self, state: &AppState, next: &Self) {
        for asset in self
            .files()
            .filter(|a| !next.files().any(|b| a.file == b.file))
        {
            if let Err(e) = tokio::fs::remove_file(directory(state).join(&asset.file)).await
                && e.kind() != std::io::ErrorKind::NotFound
            {
                tracing::warn!(error=%e,"failed to retire showcase asset");
            }
        }
    }
}

fn directory(state: &AppState) -> PathBuf {
    state.cfg.data_dir.join("showcase")
}

struct Upload {
    asset: Asset,
    path: TempPath,
}

#[derive(Default)]
pub(crate) struct Changes {
    release_version: Option<String>,
    release_notes: Option<String>,
    requirements: Option<String>,
    android: Option<Upload>,
    trailer: Option<Upload>,
    screenshots: Vec<Upload>,
    remove_android: bool,
    remove_trailer: bool,
    remove_screenshots: Vec<String>,
}

impl Changes {
    pub async fn read(&mut self, state: &AppState, name: &str, field: Field) -> AppResult<()> {
        let property = match name {
            "release_version" => Some((&mut self.release_version, 40, "版本号")),
            "release_notes" => Some((&mut self.release_notes, 2000, "更新说明")),
            "requirements" => Some((&mut self.requirements, 1000, "运行要求")),
            _ => None,
        };
        if let Some((slot, limit, label)) = property {
            let bytes = crate::games::read_bounded_field(field, "showcase", limit * 4).await?;
            let text =
                String::from_utf8(bytes).map_err(|_| AppError::bad_request("请使用 UTF-8 文本"))?;
            let value = text.trim();
            if value.chars().count() > limit
                || value.contains('\0')
                || (name == "release_version" && value.chars().any(char::is_control))
            {
                return Err(AppError::bad_request(format!(
                    "{label}格式无效或超过 {limit} 字"
                )));
            }
            *slot = Some(value.to_string());
            return Ok(());
        }
        if name.starts_with("remove_") {
            let bytes = crate::games::read_bounded_field(field, "showcase", 128).await?;
            let text =
                String::from_utf8(bytes).map_err(|_| AppError::bad_request("移除参数无效"))?;
            match name {
                "remove_android" => self.remove_android = text == "true",
                "remove_trailer" => self.remove_trailer = text == "true",
                "remove_screenshot" if self.remove_screenshots.len() < MAX_SHOTS => {
                    self.remove_screenshots.push(text)
                }
                _ => return Err(AppError::bad_request("移除的图片数量超出限制")),
            }
            return Ok(());
        }
        let Some(filename) = field.file_name().filter(|s| !s.is_empty()) else {
            return Ok(());
        };
        let ext = crate::games::game_extension(filename);
        let limit = match (name, ext.as_str()) {
            ("android_file", "apk") if self.android.is_none() => limits().apk_mib as u64,
            ("trailer_file", "mp4") if self.trailer.is_none() => limits().trailer_mib as u64,
            ("screenshot_file", "png" | "jpg" | "jpeg" | "webp")
                if self.screenshots.len() < MAX_SHOTS =>
            {
                limits().screenshot_mib as u64
            }
            _ => {
                return Err(AppError::bad_request(
                    "请检查文件格式和数量，最多上传一个 APK、一段 MP4 和 8 张宣传图",
                ));
            }
        };
        let dest = directory(state);
        tokio::fs::create_dir_all(&dest).await?;
        let (file, path) = tempfile::Builder::new()
            .prefix("media-")
            .rand_bytes(24)
            .suffix(&format!(".{ext}"))
            .tempfile_in(dest)?
            .into_parts();
        let mut writer = tokio::fs::File::from_std(file);
        let mut reader = field.into_async_read();
        let mut data = vec![0u8; 128 * 1024];
        let mut size = 0;
        let mut hash = Sha256::new();
        loop {
            let n = reader
                .read(&mut data)
                .await
                .map_err(|_| AppError::bad_request("附件上传中断"))?;
            if n == 0 {
                break;
            }
            size += n as u64;
            if size > limit * MIB {
                return Err(AppError::bad_request(format!("附件不能超过 {limit} MiB")));
            }
            hash.update(&data[..n]);
            writer.write_all(&data[..n]).await?;
        }
        writer.flush().await?;
        let mut file = writer.into_std().await;
        let valid =
            tokio::task::spawn_blocking(move || validate(&mut file, &ext, size).unwrap_or(false))
                .await
                .map_err(AppError::internal)?;
        if !valid {
            return Err(AppError::bad_request(
                "无法识别附件内容，请检查 APK、MP4 或图片格式",
            ));
        }
        let asset = Asset {
            file: path.file_name().unwrap().to_string_lossy().into_owned(),
            size,
            sha256: hex::encode(hash.finalize()),
        };
        let upload = Upload { asset, path };
        match name {
            "android_file" => self.android = Some(upload),
            "trailer_file" => self.trailer = Some(upload),
            _ => self.screenshots.push(upload),
        }
        Ok(())
    }
    pub fn apply(&self, previous: Option<&Showcase>) -> AppResult<Showcase> {
        let mut next = previous.cloned().unwrap_or_default();
        for (slot, update) in [
            (&mut next.release_version, &self.release_version),
            (&mut next.release_notes, &self.release_notes),
            (&mut next.requirements, &self.requirements),
        ] {
            if let Some(value) = update {
                slot.clone_from(value);
            }
        }
        for (slot, new, remove) in [
            (&mut next.android, &self.android, self.remove_android),
            (&mut next.trailer, &self.trailer, self.remove_trailer),
        ] {
            if remove && new.is_some() {
                return Err(AppError::bad_request("不能同时替换和移除同一附件"));
            }
            if remove {
                *slot = None;
            } else if let Some(new) = new {
                *slot = Some(new.asset.clone());
            }
        }
        for file in &self.remove_screenshots {
            let Some(i) = next.screenshots.iter().position(|a| a.file == *file) else {
                return Err(AppError::conflict("宣传图已变更，请刷新后重试"));
            };
            next.screenshots.remove(i);
        }
        next.screenshots
            .extend(self.screenshots.iter().map(|u| u.asset.clone()));
        if next.screenshots.len() > MAX_SHOTS {
            return Err(AppError::bad_request("每个作品最多保留 8 张宣传图"));
        }
        Ok(next)
    }
    pub fn commit(self) {
        for mut upload in self
            .android
            .into_iter()
            .chain(self.trailer)
            .chain(self.screenshots)
        {
            // File names are already final. Drop the unlink guard only after commit.
            upload.path.disable_cleanup(true);
        }
    }
}

fn validate(file: &mut fs::File, ext: &str, size: u64) -> std::io::Result<bool> {
    file.rewind()?;
    let mut prefix = [0u8; 12];
    file.read_exact(&mut prefix)?;
    Ok(match ext {
        "apk" if prefix.starts_with(b"PK\x03\x04") => {
            // Inspect the binary XML header only, never extract or execute the package.
            let mut archive = zip::ZipArchive::new(file)?;
            let mut manifest = archive.by_name("AndroidManifest.xml")?;
            let mut header = [0u8; 8];
            manifest.read_exact(&mut header)?;
            header[..4] == [3, 0, 8, 0]
                && manifest.size() > 8
                && manifest.size() == u32::from_le_bytes(header[4..].try_into().unwrap()) as u64
        }
        "mp4" if &prefix[4..8] == b"ftyp" => {
            let (mut pos, mut moov, mut mdat) = (0, false, false);
            for _ in 0..1024 {
                if pos == size {
                    break;
                }
                file.seek(SeekFrom::Start(pos))?;
                let mut buf = [0; 8];
                file.read_exact(&mut buf)?;
                let len = match u32::from_be_bytes(buf[..4].try_into().unwrap()) {
                    0 => size - pos,
                    1 => {
                        let mut wide = [0; 8];
                        file.read_exact(&mut wide)?;
                        let n = u64::from_be_bytes(wide);
                        if n < 16 {
                            return Ok(false);
                        }
                        n
                    }
                    n => n as u64,
                };
                if len < 8 || len > size - pos {
                    return Ok(false);
                }
                moov |= &buf[4..] == b"moov" && len > 8;
                mdat |= &buf[4..] == b"mdat" && len > 8;
                pos += len;
            }
            pos == size && moov && mdat
        }
        "png" => {
            let mut chunk = [0; 4];
            file.read_exact(&mut chunk)?;
            prefix.starts_with(b"\x89PNG\r\n\x1a\n") && &chunk == b"IHDR" && size > 32
        }
        "jpg" | "jpeg" => {
            file.seek(SeekFrom::End(-2))?;
            let mut end = [0; 2];
            file.read_exact(&mut end)?;
            prefix.starts_with(b"\xff\xd8\xff") && end == [0xff, 0xd9]
        }
        "webp" => {
            &prefix[..4] == b"RIFF"
                && &prefix[8..] == b"WEBP"
                && size > 20
                && u32::from_le_bytes(prefix[4..8].try_into().unwrap()) as u64 + 8 == size
        }
        _ => false,
    })
}

// Video players and interrupted downloads request a single byte range.
fn byte_range(value: &str, size: u64) -> Option<(u64, u64)> {
    if size == 0 {
        return None;
    }
    let (a, b) = value.strip_prefix("bytes=")?.split_once('-')?;
    let start = if a.is_empty() {
        size.saturating_sub(b.parse().ok()?)
    } else {
        a.parse().ok()?
    };
    let end = if a.is_empty() || b.is_empty() {
        size - 1
    } else {
        b.parse::<u64>().ok()?.min(size - 1)
    };
    (start <= end).then_some((start, end))
}

#[handler]
pub async fn serve(
    Data(state): Data<&AppState>,
    jar: &CookieJar,
    req: &Request,
    Path((id, name)): Path<(Uuid, String)>,
) -> AppResult<Response> {
    let user = current_user_opt(state, jar).await?;
    let missing = || AppError::not_found("文件已更新或不可用");
    let apk = name.ends_with(".apk");
    if apk && user.is_none() {
        return Err(AppError::unauthorized("请先登录再下载"));
    }
    let sqlx::types::Json(info): sqlx::types::Json<Showcase> = sqlx::query_scalar(
        "SELECT showcase FROM games WHERE id=$1 AND
        ((status='published' AND ($2 OR 'normal'=ANY(space_tags))) OR (NOT $3 AND author_id=$4))",
    )
    .bind(id)
    .bind(user.as_ref().is_some_and(|u| u.can_access_private_space))
    .bind(apk)
    .bind(user.map(|u| u.id))
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(missing)?;
    let asset = info.files().find(|a| a.file == name).ok_or_else(missing)?;
    let (mut file, size) = crate::games::open_asset(&directory(state).join(&asset.file)).await?;
    if size != asset.size || size == 0 {
        return Err(missing());
    }
    let mut response = Response::builder()
        .header(header::CACHE_CONTROL, "private, no-store")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(
            header::CONTENT_SECURITY_POLICY,
            "default-src 'none'; sandbox",
        )
        .header(header::ACCEPT_RANGES, "bytes");
    if apk {
        response = response
            .content_type("application/vnd.android.package-archive")
            .header(
                header::CONTENT_DISPOSITION,
                format!(
                    "attachment; filename=\"games-hub-{}.apk\"",
                    &asset.sha256[..12]
                ),
            );
    } else {
        response = response.content_type(
            mime_guess::from_path(&name)
                .first_or_octet_stream()
                .as_ref(),
        );
    }
    let len = if let Some(range) = req.headers().get(header::RANGE) {
        let Some((start, end)) = range.to_str().ok().and_then(|s| byte_range(s, size)) else {
            return Ok(response
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(header::CONTENT_RANGE, format!("bytes */{size}"))
                .finish());
        };
        file.seek(SeekFrom::Start(start)).await?;
        response = response
            .status(StatusCode::PARTIAL_CONTENT)
            .header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{size}"));
        end - start + 1
    } else {
        size
    };
    Ok(response
        .header(header::CONTENT_LENGTH, len)
        .body(Body::from_async_read(file.take(len))))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn seek_and_suffix_ranges_stay_inside_the_file() {
        assert_eq!(byte_range("bytes=0-0", 10), Some((0, 0)));
        assert_eq!(byte_range("bytes=3-", 10), Some((3, 9)));
        assert_eq!(byte_range("bytes=-3", 10), Some((7, 9)));
        assert_eq!(byte_range("bytes=-15", 10), Some((0, 9)));
        assert_eq!(byte_range("bytes=2-99", 10), Some((2, 9)));
        for range in [
            "bytes=10-",
            "bytes=-0",
            "bytes=8-7",
            "bytes=0-1,5-6",
            "bytes=-",
            "items=1-2",
        ] {
            assert_eq!(byte_range(range, 10), None);
        }
    }

    #[test]
    fn edits_merge_under_the_limit_and_never_delete_unrelated_files() {
        let mut old: Showcase = serde_json::from_str("{}").unwrap();
        let image = |i: usize| Asset {
            file: format!("{i}.png"),
            size: 1,
            sha256: String::new(),
        };
        old.screenshots = (0..MAX_SHOTS).map(image).collect();
        old.release_version = "1.0".into();
        let path = tempfile::NamedTempFile::new().unwrap().into_temp_path();
        let scratch = path.to_path_buf();
        let mut changes = Changes {
            screenshots: vec![Upload {
                asset: image(9),
                path,
            }],
            ..Default::default()
        };
        assert!(changes.apply(Some(&old)).is_err());
        changes.remove_screenshots.push("foreign.png".into());
        assert!(changes.apply(Some(&old)).is_err());
        changes.remove_screenshots = vec!["1.png".into()];
        let updated = changes.apply(Some(&old)).unwrap();
        assert_eq!(updated.screenshots.len(), MAX_SHOTS);
        assert_eq!(updated.screenshots[1].file, "2.png");
        assert_eq!(updated.screenshots.last().unwrap().file, "9.png");
        assert_eq!(updated.release_version, "1.0");
        drop(changes);
        assert!(!scratch.exists());
    }
}
