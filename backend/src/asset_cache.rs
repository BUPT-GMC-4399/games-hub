use std::{
    collections::HashMap,
    fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, RwLock},
    time::{Duration, Instant},
};

use flate2::{Compression, write::GzEncoder};
use tokio::sync::Mutex as AsyncMutex;
use uuid::Uuid;

const MAX_META_ENTRIES: usize = 2048;
const MAX_SPA_ENTRIES: usize = 128;
const COPY_BUF: usize = 64 * 1024;

#[derive(Clone, Copy)]
struct BundleEntry {
    game_id: Uuid,
    bundle_id: Uuid,
    expires_at: Instant,
}

#[derive(Clone, Copy)]
struct CoverEntry {
    exists: bool,
    expires_at: Instant,
}

pub struct CachedSpaFile {
    pub raw: Vec<u8>,
    pub gzip: Option<Vec<u8>>,
    pub mime: String,
}

pub struct AssetCache {
    ttl: Duration,
    bundles: RwLock<HashMap<(Uuid, bool), BundleEntry>>,
    covers: RwLock<HashMap<String, CoverEntry>>,
    spa: RwLock<HashMap<PathBuf, Arc<CachedSpaFile>>>,
    gzip_locks: AsyncMutex<HashMap<PathBuf, Arc<AsyncMutex<()>>>>,
}

impl AssetCache {
    pub fn new(ttl: Duration) -> Self {
        Self {
            ttl,
            bundles: RwLock::new(HashMap::new()),
            covers: RwLock::new(HashMap::new()),
            spa: RwLock::new(HashMap::new()),
            gzip_locks: AsyncMutex::new(HashMap::new()),
        }
    }

    pub fn get_bundle(&self, id: Uuid, allow_legacy: bool) -> Option<(Uuid, Uuid)> {
        let now = Instant::now();
        let map = self.bundles.read().ok()?;
        let entry = map.get(&(id, allow_legacy))?;
        if entry.expires_at > now {
            Some((entry.game_id, entry.bundle_id))
        } else {
            None
        }
    }

    pub fn put_bundle(&self, id: Uuid, allow_legacy: bool, game_id: Uuid, bundle_id: Uuid) {
        if self.ttl.is_zero() {
            return;
        }
        let now = Instant::now();
        if let Ok(mut map) = self.bundles.write() {
            if map.len() >= MAX_META_ENTRIES {
                map.retain(|_, v| v.expires_at > now);
                if map.len() >= MAX_META_ENTRIES {
                    map.clear();
                }
            }
            map.insert(
                (id, allow_legacy),
                BundleEntry {
                    game_id,
                    bundle_id,
                    expires_at: now + self.ttl,
                },
            );
        }
    }

    pub fn invalidate_game(&self, game_id: Uuid) {
        if let Ok(mut map) = self.bundles.write() {
            map.retain(|_, v| v.game_id != game_id);
        }
    }

    pub fn get_cover(&self, file: &str) -> Option<bool> {
        let now = Instant::now();
        let map = self.covers.read().ok()?;
        let entry = map.get(file)?;
        if entry.expires_at > now {
            Some(entry.exists)
        } else {
            None
        }
    }

    pub fn put_cover(&self, file: String, exists: bool) {
        if self.ttl.is_zero() {
            return;
        }
        let now = Instant::now();
        if let Ok(mut map) = self.covers.write() {
            if map.len() >= MAX_META_ENTRIES {
                map.retain(|_, v| v.expires_at > now);
                if map.len() >= MAX_META_ENTRIES {
                    map.clear();
                }
            }
            map.insert(
                file,
                CoverEntry {
                    exists,
                    expires_at: now + self.ttl,
                },
            );
        }
    }

    pub fn invalidate_cover(&self, file: &str) {
        if let Ok(mut map) = self.covers.write() {
            map.remove(file);
        }
    }

    pub async fn get_or_load_spa(&self, path: &Path) -> Option<Arc<CachedSpaFile>> {
        if let Ok(map) = self.spa.read()
            && let Some(hit) = map.get(path)
        {
            return Some(Arc::clone(hit));
        }

        let raw = tokio::fs::read(path).await.ok()?;
        let mime = crate::content_type_for_static(path);
        let should_compress = raw.len() >= 1024
            && (mime.starts_with("text/")
                || matches!(
                    mime.as_str(),
                    "application/json"
                        | "application/javascript"
                        | "image/svg+xml"
                        | "application/xml"
                ));

        let gzip = if should_compress {
            let src = raw.clone();
            tokio::task::spawn_blocking(move || compress_bytes_gzip(&src))
                .await
                .ok()
                .flatten()
                .filter(|gz| gz.len() < raw.len())
        } else {
            None
        };

        let cached = Arc::new(CachedSpaFile { raw, gzip, mime });
        if let Ok(mut map) = self.spa.write() {
            if map.len() >= MAX_SPA_ENTRIES {
                map.clear();
            }
            map.insert(path.to_path_buf(), Arc::clone(&cached));
        }
        Some(cached)
    }

    /// Ensures a pre-compressed `.ghub.gz` sidecar exists for an immutable game asset.
    /// Concurrent requests for the same asset share a single compression pass (singleflight).
    pub async fn ensure_precompressed_gzip(
        &self,
        source_path: &Path,
        variant_tag: &str,
        prefix: Vec<u8>,
        skip_source_bytes: u64,
    ) -> io::Result<PathBuf> {
        let target = sidecar_gzip_path(source_path, variant_tag)?;
        if tokio::fs::metadata(&target).await.is_ok() {
            return Ok(target);
        }

        let lock = {
            let mut locks = self.gzip_locks.lock().await;
            if locks.len() > 512 {
                locks.retain(|_, v| Arc::strong_count(v) > 1);
            }
            Arc::clone(
                locks
                    .entry(target.clone())
                    .or_insert_with(|| Arc::new(AsyncMutex::new(()))),
            )
        };

        let _guard = lock.lock().await;
        if tokio::fs::metadata(&target).await.is_ok() {
            return Ok(target);
        }

        let src = source_path.to_path_buf();
        let dst = target.clone();
        tokio::task::spawn_blocking(move || {
            build_sidecar_gzip(&src, &dst, &prefix, skip_source_bytes)
        })
        .await
        .map_err(io::Error::other)??;

        Ok(target)
    }
}

pub fn sidecar_gzip_path(source_path: &Path, variant_tag: &str) -> io::Result<PathBuf> {
    let name = source_path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "invalid asset filename"))?;
    let parent = source_path
        .parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "missing parent directory"))?;
    Ok(parent.join(format!(".{name}.{variant_tag}.ghub.gz")))
}

fn build_sidecar_gzip(
    source_path: &Path,
    target_path: &Path,
    prefix: &[u8],
    skip_source_bytes: u64,
) -> io::Result<()> {
    let parent = target_path
        .parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "missing target parent"))?;
    let tmp_path = parent.join(format!(".tmp-{}.ghub.gz", Uuid::new_v4().simple()));

    let write_res = (|| -> io::Result<()> {
        let mut input = fs::File::open(source_path)?;
        if skip_source_bytes > 0 {
            io::copy(
                &mut io::Read::by_ref(&mut input).take(skip_source_bytes),
                &mut io::sink(),
            )?;
        }
        let out_file = fs::File::create(&tmp_path)?;
        let mut encoder = GzEncoder::new(
            io::BufWriter::with_capacity(COPY_BUF, out_file),
            Compression::new(4),
        );
        if !prefix.is_empty() {
            encoder.write_all(prefix)?;
        }
        let mut buf = vec![0u8; COPY_BUF];
        loop {
            let n = input.read(&mut buf)?;
            if n == 0 {
                break;
            }
            encoder.write_all(&buf[..n])?;
        }
        let mut writer = encoder.finish()?;
        writer.flush()?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    if let Err(err) = fs::rename(&tmp_path, target_path) {
        let _ = fs::remove_file(&tmp_path);
        if target_path.is_file() {
            return Ok(());
        }
        return Err(err);
    }
    Ok(())
}

fn compress_bytes_gzip(input: &[u8]) -> Option<Vec<u8>> {
    let mut encoder = GzEncoder::new(Vec::with_capacity(input.len() / 2), Compression::new(6));
    encoder.write_all(input).ok()?;
    encoder.finish().ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::read::MultiGzDecoder;
    use tempfile::tempdir;

    #[test]
    fn ttl_cache_stores_and_invalidates_bundles_and_covers() {
        let cache = AssetCache::new(Duration::from_secs(30));
        let game_id = Uuid::new_v4();
        let bundle_id = Uuid::new_v4();
        cache.put_bundle(bundle_id, false, game_id, bundle_id);
        assert_eq!(
            cache.get_bundle(bundle_id, false),
            Some((game_id, bundle_id))
        );
        cache.invalidate_game(game_id);
        assert_eq!(cache.get_bundle(bundle_id, false), None);

        cache.put_cover("cover.png".to_owned(), true);
        assert_eq!(cache.get_cover("cover.png"), Some(true));
        cache.invalidate_cover("cover.png");
        assert_eq!(cache.get_cover("cover.png"), None);
    }

    #[tokio::test]
    async fn singleflight_precompresses_with_runtime_prefix() {
        let dir = tempdir().unwrap();
        let src = dir.path().join("index.html");
        let original = format!(
            "<!doctype html><html><body>{}</body></html>",
            "x".repeat(4096)
        );
        fs::write(&src, &original).unwrap();

        let cache = Arc::new(AssetCache::new(Duration::from_secs(30)));
        let prefix = b"<!doctype html><script>bridge()</script><html><body>".to_vec();
        let skip = "<!doctype html><html><body>".len() as u64;

        let mut tasks = Vec::new();
        for _ in 0..8 {
            let c = Arc::clone(&cache);
            let p = src.clone();
            let pref = prefix.clone();
            tasks.push(tokio::spawn(async move {
                c.ensure_precompressed_gzip(&p, "r4", pref, skip)
                    .await
                    .unwrap()
            }));
        }
        let mut paths = Vec::new();
        for t in tasks {
            paths.push(t.await.unwrap());
        }
        let expected_path = sidecar_gzip_path(&src, "r4").unwrap();
        assert!(paths.iter().all(|p| p == &expected_path));

        let gz_bytes = fs::read(&expected_path).unwrap();
        let mut decoded = String::new();
        MultiGzDecoder::new(&gz_bytes[..])
            .read_to_string(&mut decoded)
            .unwrap();
        assert_eq!(
            decoded,
            format!(
                "<!doctype html><script>bridge()</script><html><body>{}</body></html>",
                "x".repeat(4096)
            )
        );
    }
}
