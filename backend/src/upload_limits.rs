use std::{path::Path, sync::OnceLock};

use anyhow::{Context, Result, ensure};
use poem::{handler, http::StatusCode, web::Json};
use serde::{Deserialize, Serialize};
use tokio::sync::{Semaphore, SemaphorePermit};

use crate::error::{AppError, AppResult};

pub const MIB: usize = 1024 * 1024;
const DEFAULTS: &str = include_str!("../upload-limits.json");
static CONFIG: OnceLock<UploadLimits> = OnceLock::new();
static ARCHIVES: Semaphore = Semaphore::const_new(2);

#[derive(Debug, Clone, Copy, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct UploadLimits {
    pub zip_mib: Option<usize>,
    pub unpacked_mib: usize,
    pub gzip_html_mib: usize,
    pub zip_files: usize,
    pub exe_mib: Option<usize>,
    pub html_mib: Option<usize>,
    pub cover_mib: Option<usize>,
    pub apk_mib: usize,
    pub trailer_mib: usize,
    pub screenshot_mib: usize,
    pub mcp_file_mib: usize,
    pub mcp_request_mib: usize,
}

fn parse(raw: &str) -> Result<UploadLimits> {
    let config: UploadLimits = serde_json::from_str(raw)?;
    let supplied: serde_json::Value = serde_json::from_str(raw)?;
    for (key, value) in serde_json::to_value(config)?.as_object().unwrap() {
        ensure!(
            supplied.get(key).is_some(),
            "missing {key}, use null for no file limit"
        );
        if value.is_null() {
            continue;
        }
        let n = value.as_u64().unwrap();
        // Byte limits must leave room for the extra byte used to detect overflow.
        let max = if key == "zip_files" {
            100_000
        } else {
            (usize::MAX as u64 / MIB as u64).min(1_048_576)
        };
        ensure!((1..=max).contains(&n), "{key} must be between 1 and {max}");
    }
    ensure!(
        config.mcp_request_mib > config.mcp_file_mib,
        "MCP request must exceed the file limit"
    );
    Ok(config)
}

pub fn init(data_dir: &Path) -> Result<()> {
    let path = data_dir.join("upload-limits.json");
    let config = match std::fs::read_to_string(&path) {
        Ok(raw) => parse(&raw).with_context(|| format!("invalid {}", path.display()))?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => parse(DEFAULTS)?,
        Err(e) => return Err(e).with_context(|| format!("cannot read {}", path.display())),
    };
    CONFIG
        .set(config)
        .map_err(|_| anyhow::anyhow!("limits already initialized"))?;
    tracing::info!(?config, "upload limits loaded");
    Ok(())
}

pub fn limits() -> &'static UploadLimits {
    CONFIG.get_or_init(|| parse(DEFAULTS).expect("invalid embedded upload limits"))
}

#[handler]
pub async fn public_limits() -> Json<UploadLimits> {
    Json(*limits())
}

pub fn archive_slot() -> AppResult<SemaphorePermit<'static>> {
    ARCHIVES.try_acquire().map_err(|_| {
        AppError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "正在处理其他游戏包，请稍后重试",
        )
    })
}

pub fn check_size(bytes: u64, max_mib: Option<usize>) -> AppResult<()> {
    if let Some(max) = max_mib
        && bytes > (max * MIB) as u64
    {
        return Err(AppError::bad_request(format!("文件不能超过 {max} MiB")));
    }
    Ok(())
}

pub fn check_space(dir: &Path, bytes: u64) -> AppResult<()> {
    if fs2::available_space(dir)? < bytes.saturating_add(64 * MIB as u64) {
        return Err(AppError::new(
            StatusCode::INSUFFICIENT_STORAGE,
            "服务器剩余空间不足，无法保存游戏包",
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn independent_limits_and_invalid_configuration() {
        let mut json = serde_json::to_value(parse(DEFAULTS).unwrap()).unwrap();
        json["exe_mib"] = 96.into();
        json["zip_mib"] = 512.into();
        let changed = parse(&json.to_string()).unwrap();
        assert_eq!((changed.zip_mib, changed.exe_mib), (Some(512), Some(96)));
        assert!(check_size(u64::MAX, None).is_ok());
        assert!(check_size((512 * MIB) as u64, changed.zip_mib).is_ok());
        assert!(check_size((512 * MIB) as u64 + 1, changed.zip_mib).is_err());
        assert!(check_size((96 * MIB) as u64 + 1, changed.exe_mib).is_err());
        for (key, n) in [
            ("zip_files", 0),
            ("zip_mib", u64::MAX),
            ("typo", 1),
            ("mcp_request_mib", 1),
        ] {
            let mut invalid = json.clone();
            invalid[key] = n.into();
            assert!(parse(&invalid.to_string()).is_err());
        }
        assert!(parse("{}").is_err());
    }
}
