//! Browser-owned installation: prepare a store URL or a local Firefox package.
use crate::config;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Cursor, Read, Write},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
use tauri::ipc::Channel;

const MAX_XPI: usize = 16 * 1024 * 1024;
const MAX_JSON: usize = 64 * 1024;
const GITHUB: &str = "https://github.com/Anfioo/WingHarness/releases";
const R2: &str = "https://wingharness.dpdns.org/WingHarness";
const XPI: &str = "wingharness-firefox.xpi";
const INDEX: &str = "extensions.json";

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    Github,
    Cloudflare,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Release {
    release: String,
    store_id: Option<String>,
    edge_store_id: Option<String>,
    firefox: Option<Package>,
}

#[derive(Serialize, Deserialize)]
struct Package {
    filename: String,
    version: String,
    sha256: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    store_id: Option<String>,
    edge_store_id: Option<String>,
    firefox_version: Option<String>,
    local_version: Option<String>,
}

fn root() -> PathBuf {
    config::dir().join("runtime/browser-extension")
}
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn parse_release(bytes: &[u8]) -> Result<Release, String> {
    let info: Release = serde_json::from_slice(bytes).map_err(err)?;
    let tag = info
        .release
        .strip_prefix('v')
        .ok_or("Missing release prefix")?;
    semver::Version::parse(tag).map_err(err)?;
    if [info.store_id.as_ref(), info.edge_store_id.as_ref()]
        .into_iter()
        .flatten()
        .any(|s| s.len() != 32 || !s.bytes().all(|b| (b'a'..=b'p').contains(&b)))
    {
        return Err("Invalid browser extension store ID".into());
    }
    if let Some(pkg) = &info.firefox {
        if !pkg
            .version
            .split('.')
            .all(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
            || pkg.filename != format!("wingharness-firefox-{}.xpi", pkg.version)
            || pkg.sha256.len() != 64
            || !pkg.sha256.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err("Invalid Firefox release metadata".into());
        }
    }
    Ok(info)
}

// Firefox itself verifies the Mozilla signature before granting permissions.
fn xpi_version(bytes: &[u8]) -> Result<String, String> {
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).map_err(err)?;
    if !archive
        .file_names()
        .any(|name| name.is_ok_and(|name| name.eq_ignore_ascii_case("META-INF/mozilla.rsa")))
    {
        return Err("Unsigned Firefox extension".into());
    }
    let mut data = Vec::new();
    archive
        .by_name("manifest.json")
        .map_err(err)?
        .take(MAX_JSON as u64 + 1)
        .read_to_end(&mut data)
        .map_err(err)?;
    if data.len() > MAX_JSON {
        return Err("Oversized extension manifest".into());
    }
    let manifest: serde_json::Value = serde_json::from_slice(&data).map_err(err)?;
    if manifest["browser_specific_settings"]["gecko"]["id"]
        != "wingharness-capture@wingharness.local"
    {
        return Err("Unexpected Firefox extension ID".into());
    }
    manifest["version"]
        .as_str()
        .map(str::to_owned)
        .ok_or_else(|| "Missing extension version".into())
}

fn read_capped(path: &Path, limit: usize) -> Result<Vec<u8>, String> {
    let mut data = Vec::new();
    fs::File::open(path)
        .map_err(err)?
        .take(limit as u64 + 1)
        .read_to_end(&mut data)
        .map_err(err)?;
    if data.len() > limit {
        return Err("Extension file too large".into());
    }
    Ok(data)
}

fn save(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let dir = path.parent().ok_or("Missing extension directory")?;
    fs::create_dir_all(dir).map_err(err)?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(err)?;
    tmp.write_all(bytes).map_err(err)?;
    tmp.persist(path).map_err(err)?;
    Ok(())
}

fn cached(dir: &Path) -> Result<Release, String> {
    parse_release(&read_capped(&dir.join(INDEX), MAX_JSON)?)
}
fn status(dir: &Path) -> Status {
    let info = cached(dir).ok();
    Status {
        edge_store_id: info.as_ref().and_then(|i| i.edge_store_id.clone()),
        store_id: info.as_ref().and_then(|i| i.store_id.clone()),
        firefox_version: info.and_then(|i| i.firefox.map(|p| p.version)),
        local_version: read_capped(&dir.join(XPI), MAX_XPI)
            .and_then(|b| xpi_version(&b))
            .ok(),
    }
}

pub(super) fn install_target(family: &str) -> Result<String, String> {
    let dir = root();
    match family {
        "edge" => Ok(format!(
            "https://microsoftedge.microsoft.com/addons/detail/{}",
            cached(&dir)?
                .edge_store_id
                .ok_or("Edge listing unavailable")?
        )),
        "chrome" => Ok(format!(
            "https://chromewebstore.google.com/detail/{}",
            cached(&dir)?.store_id.ok_or("Store listing unavailable")?
        )),
        "firefox" => {
            let path = dir.join(XPI);
            xpi_version(&read_capped(&path, MAX_XPI)?)?;
            url::Url::from_file_path(path)
                .map(|url| url.to_string())
                .map_err(|_| "Invalid Firefox extension path".into())
        }
        _ => Err("Unknown browser family".into()),
    }
}

async fn fetch(
    url: String,
    limit: usize,
    progress: Option<Channel<serde_json::Value>>,
) -> Result<Vec<u8>, String> {
    let mut response = reqwest::Client::builder()
        .https_only(true)
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(err)?
        .get(url)
        .send()
        .await
        .map_err(err)?
        .error_for_status()
        .map_err(err)?;
    let total = response.content_length();
    if total.is_some_and(|n| n > limit as u64) {
        return Err("Extension download too large".into());
    }
    let mut bytes = Vec::new();
    let start = Instant::now();
    while let Some(chunk) = response.chunk().await.map_err(err)? {
        if bytes.len() + chunk.len() > limit {
            return Err("Extension download too large".into());
        }
        bytes.extend_from_slice(&chunk);
        if let Some(channel) = &progress {
            let received = bytes.len();
            let _ = channel.send(serde_json::json!({
                "received": received,
                "total": total,
                "value": total.filter(|n| *n > 0).map(|n| received as f64 / n as f64),
                "speed": received as f64 / start.elapsed().as_secs_f64().max(0.001),
            }));
        }
    }
    Ok(bytes)
}

#[tauri::command]
pub async fn extension_status() -> Status {
    status(&root())
}

#[tauri::command]
pub async fn extension_check(source: Source) -> Result<Status, String> {
    let url = match source {
        Source::Github => format!("{GITHUB}/latest/download/{INDEX}"),
        Source::Cloudflare => format!("{R2}/latest/{INDEX}"),
    };
    let dir = root();
    let info = parse_release(&fetch(url, MAX_JSON, None).await?)?;
    save(&dir.join(INDEX), &serde_json::to_vec(&info).map_err(err)?)?;
    Ok(status(&dir))
}

#[tauri::command]
pub async fn extension_download(
    source: Source,
    progress: Channel<serde_json::Value>,
) -> Result<Status, String> {
    let dir = root();
    let info = cached(&dir)?;
    let pkg = info.firefox.ok_or("No signed Firefox package available")?;
    let base = match source {
        Source::Github => format!("{GITHUB}/download"),
        Source::Cloudflare => R2.to_owned(),
    };
    let url = format!("{base}/{}/{}", info.release, pkg.filename);
    let bytes = fetch(url, MAX_XPI, Some(progress)).await?;
    if !format!("{:x}", Sha256::digest(&bytes)).eq_ignore_ascii_case(&pkg.sha256)
        || xpi_version(&bytes)? != pkg.version
    {
        return Err("Firefox package verification failed".into());
    }
    save(&dir.join(XPI), &bytes)?;
    Ok(status(&dir))
}

#[tauri::command]
pub async fn extension_remove() -> Result<Status, String> {
    let dir = root();
    match fs::remove_file(dir.join(XPI)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(err(e)),
        _ => (),
    }
    Ok(status(&dir))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture(id: &str, signed: bool) -> Vec<u8> {
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        let options = zip::write::SimpleFileOptions::default();
        zip.start_file("manifest.json", options).unwrap();
        let manifest = serde_json::json!({
            "version": "0.1.0", "browser_specific_settings": {"gecko": {"id": id}}
        });
        zip.write_all(manifest.to_string().as_bytes()).unwrap();
        if signed {
            zip.start_file("META-INF/mozilla.rsa", options).unwrap();
            zip.write_all(b"signature marker only").unwrap();
        }
        zip.finish().unwrap().into_inner()
    }

    #[test]
    fn offline_status_requires_a_matching_package_not_just_a_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(XPI);
        let id = "wingharness-capture@wingharness.local";
        for bytes in [
            vec![0],
            fixture(id, false),
            fixture("other@example.org", true),
        ] {
            save(&path, &bytes).unwrap();
            assert!(status(dir.path()).local_version.is_none());
        }
        save(&path, &fixture(id, true)).unwrap();
        assert_eq!(status(dir.path()).local_version.as_deref(), Some("0.1.0"));
    }

    #[test]
    fn rejects_untrusted_paths_and_store_links() {
        let mut info = serde_json::json!({"release":"v0.0.48","storeId":"a".repeat(32),"firefox":{"filename":"wingharness-firefox-0.1.0.xpi","version":"0.1.0","sha256":"0".repeat(64)}});
        let valid = |v: &serde_json::Value| parse_release(v.to_string().as_bytes()).is_ok();
        assert!(valid(&info));
        info["firefox"]["filename"] = "../other.xpi".into();
        assert!(!valid(&info));
        info["firefox"] = serde_json::Value::Null;
        assert!(valid(&info));
        info["storeId"] = "https://example.org".into();
        assert!(!valid(&info));
        info["storeId"] = serde_json::Value::Null;
        info["edgeStoreId"] = "p".repeat(32).into();
        assert!(valid(&info));
        info["edgeStoreId"] = "invalid".into();
        assert!(!valid(&info));
        info["edgeStoreId"] = serde_json::Value::Null;
        info["release"] = "v1.2.3/../../other".into();
        assert!(!valid(&info));
    }
}
