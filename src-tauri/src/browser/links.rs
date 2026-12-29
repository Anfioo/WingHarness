//! The bookmark store: `<data dir>/browser/links.json`.
//!
//! A bookmark is the body of a sidebar `kind: "link"` entry: the layout file
//! keeps only `{ id, link }`, and the sidebar fills in the URL, label and icon
//! from here. Deleting a bookmark therefore leaves the layout untouched — the
//! entry resolves to nothing until a bookmark with the same id comes back.
//!
//! # File handling
//!
//! Writes go through a temp file beside the target, are flushed and then
//! renamed over it, the same dance `sidebar` uses, so a crash never leaves a
//! half-written file in place. A file that will not parse is moved aside as
//! `<file>.bak-<unix seconds>` and reported as `recovered`; it is never silently
//! deleted. A file from a newer build (`version > 1`) is refused and left
//! exactly as it is.
//!
//! The returned list is always sorted by creation time. `recovered` is a
//! transient answer, not part of the file.

use std::collections::HashSet;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use super::BrowserError;

const DIR_NAME: &str = "browser";
const FILE_NAME: &str = "links.json";
const VERSION: u32 = 1;

/// The most bookmarks one file may hold. Refused on save rather than truncated,
/// so the caller learns its edit was too large instead of losing rows.
const MAX_ENTRIES: usize = 500;

const ID_PREFIX: &str = "l_";
const ID_LENGTH: usize = 6;
const ID_ATTEMPTS: usize = 16;

const CODE_INVALID_INPUT: &str = "invalid-input";
const CODE_UNSUPPORTED_VERSION: &str = "unsupported-version";
const CODE_INTERNAL: &str = "internal";

/// Distinguishes the temp files of two saves racing each other.
static WRITE_SEQ: AtomicU64 = AtomicU64::new(0);

/// Serializes the read-modify-write of `remove`, so two removals cannot each
/// load the old list and then overwrite the other's result.
static WRITE_LOCK: Mutex<()> = Mutex::new(());

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Link {
    pub id: String,
    pub url: String,
    pub label: String,
    pub created_at: i64,
}

/// The whole file, with `recovered` telling a caller the original was
/// unreadable and has been set aside (it is never silently discarded).
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinksFile {
    pub version: u32,
    pub links: Vec<Link>,
    pub recovered: bool,
}

/// What actually goes on disk: the transient `recovered` flag is not written,
/// so a recovered file does not read as if the *new* file were damaged too.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredLinks {
    #[serde(default = "initial_version")]
    version: u32,
    #[serde(default)]
    links: Vec<Link>,
}

fn initial_version() -> u32 {
    VERSION
}

impl StoredLinks {
    fn empty() -> Self {
        Self {
            version: VERSION,
            links: Vec::new(),
        }
    }
}

fn dir() -> PathBuf {
    crate::config::dir().join(DIR_NAME)
}

/// The store file inside `dir`; tests build their own directory instead of
/// touching the real data directory.
fn links_path_in(dir: &Path) -> PathBuf {
    dir.join(FILE_NAME)
}

/// The saved bookmarks.
pub fn load() -> Result<LinksFile, String> {
    load_in(&dir())
}

/// Replaces the saved bookmarks.
///
/// The caller sends the complete list, so this is a whole-file replacement
/// rather than a merge. Blank labels fall back to the URL's host; blank ids are
/// generated. The URL's shape is not judged here — the navigation gate owns
/// that — only that it is not empty.
pub fn save(links: Vec<Link>) -> Result<LinksFile, String> {
    save_in(&dir(), links)
}

/// Removes one bookmark by id. A missing id is not an error.
pub fn remove(id: &str) -> Result<LinksFile, String> {
    remove_in(&dir(), id)
}

fn load_in(dir: &Path) -> Result<LinksFile, String> {
    let target = links_path_in(dir);
    let bytes = match fs::read(&target) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(LinksFile {
                version: VERSION,
                links: Vec::new(),
                recovered: false,
            });
        }
        Err(error) => {
            eprintln!(
                "browser_links_read_failed path={} error={error}",
                target.display()
            );
            set_aside(&target);
            return Ok(recovered_file(StoredLinks::empty()));
        }
    };

    let value: serde_json::Value = match serde_json::from_slice(&bytes) {
        Ok(value) => value,
        Err(error) => {
            eprintln!(
                "browser_links_parse_failed path={} error={error}",
                target.display()
            );
            set_aside(&target);
            return Ok(recovered_file(StoredLinks::empty()));
        }
    };

    // Checked before deserializing: a newer file may use a shape this build
    // cannot parse, and it must still be refused rather than backed up.
    if let Some(version) = value.get("version").and_then(serde_json::Value::as_u64) {
        if version > u64::from(VERSION) {
            return Err(failure(
                CODE_UNSUPPORTED_VERSION,
                format!(
                    "The bookmark file uses version {version}; this build understands version {VERSION}."
                ),
            ));
        }
    }

    let mut stored: StoredLinks = match serde_json::from_value(value) {
        Ok(stored) => stored,
        Err(error) => {
            eprintln!(
                "browser_links_parse_failed path={} error={error}",
                target.display()
            );
            set_aside(&target);
            return Ok(recovered_file(StoredLinks::empty()));
        }
    };

    if stored.version == 0 {
        stored.version = VERSION;
    }
    stored.links = sorted(stored.links);
    Ok(file_of(stored, false))
}

fn save_in(dir: &Path, links: Vec<Link>) -> Result<LinksFile, String> {
    if links.len() > MAX_ENTRIES {
        return Err(failure(
            CODE_INVALID_INPUT,
            format!(
                "At most {MAX_ENTRIES} bookmarks can be saved; got {}.",
                links.len()
            ),
        ));
    }

    let _guard = lock();
    let mut taken: HashSet<String> = links
        .iter()
        .filter(|link| !link.id.trim().is_empty())
        .map(|link| link.id.clone())
        .collect();

    let mut checked = Vec::with_capacity(links.len());
    for mut link in links {
        let url = link.url.trim().to_string();
        if url.is_empty() {
            return Err(failure(CODE_INVALID_INPUT, "A bookmark has no URL."));
        }
        link.url = url;

        let label = link.label.trim().to_string();
        link.label = if label.is_empty() {
            label_from_url(&link.url)
        } else {
            label
        };

        if link.id.trim().is_empty() {
            let id = new_id(&taken)?;
            taken.insert(id.clone());
            link.id = id;
        }
        checked.push(link);
    }

    let links = sorted(checked);
    write_at(&links_path_in(dir), &links)?;
    Ok(LinksFile {
        version: VERSION,
        links,
        recovered: false,
    })
}

fn remove_in(dir: &Path, id: &str) -> Result<LinksFile, String> {
    let _guard = lock();
    let current = load_in(dir)?;
    let mut links = current.links;
    let before = links.len();
    links.retain(|link| link.id != id);

    // A removal that removed nothing must not rewrite the file: a read-only
    // request should not materialize a store, nor overwrite a recovered one.
    if links.len() != before {
        write_at(&links_path_in(dir), &links)?;
    }

    Ok(LinksFile {
        version: current.version,
        links,
        recovered: current.recovered,
    })
}

fn file_of(stored: StoredLinks, recovered: bool) -> LinksFile {
    LinksFile {
        version: stored.version,
        links: stored.links,
        recovered,
    }
}

fn recovered_file(stored: StoredLinks) -> LinksFile {
    file_of(stored, true)
}

/// Ascending creation time, with the id as a stable tie-breaker so the same
/// input always writes the same file.
fn sorted(mut links: Vec<Link>) -> Vec<Link> {
    links.sort_by(|left, right| {
        left.created_at
            .cmp(&right.created_at)
            .then_with(|| left.id.cmp(&right.id))
    });
    links
}

/// The host a bookmark without a label is named after, or the URL itself when
/// it has no parsable host.
fn label_from_url(url: &str) -> String {
    url::Url::parse(url)
        .ok()
        .and_then(|parsed| parsed.host_str().map(str::to_string))
        .filter(|host| !host.is_empty())
        .unwrap_or_else(|| url.to_string())
}

/// `l_` plus six lowercase hex characters, never reusing an id already in the
/// list. Six characters keep a bookmark id short enough to read in the layout
/// file while leaving collisions rare; a collision retries.
fn new_id(taken: &HashSet<String>) -> Result<String, String> {
    for _ in 0..ID_ATTEMPTS {
        let random = uuid::Uuid::new_v4().simple().to_string();
        let id = format!("{ID_PREFIX}{}", &random[..ID_LENGTH]);
        if !taken.contains(&id) {
            return Ok(id);
        }
    }
    Err(failure(
        CODE_INTERNAL,
        "Could not allocate a bookmark id after several attempts.",
    ))
}

fn lock() -> std::sync::MutexGuard<'static, ()> {
    WRITE_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Writes the list atomically: a temp file beside the target, flushed to disk,
/// then renamed over it. The temp file is removed on failure.
fn write_at(target: &Path, links: &[Link]) -> Result<(), String> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("Failed to create {}: {error}", parent.display()))?;
    }

    let stored = StoredLinks {
        version: VERSION,
        links: links.to_vec(),
    };
    let json = serde_json::to_vec_pretty(&stored)
        .map_err(|error| format!("Failed to serialize the bookmark file: {error}"))?;

    let temp = temp_path(target);
    let result = write_and_rename(&temp, target, &json);
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result.map_err(|error| format!("Failed to write {}: {error}", target.display()))
}

fn write_and_rename(temp: &Path, target: &Path, json: &[u8]) -> std::io::Result<()> {
    {
        let mut file = fs::File::create(temp)?;
        file.write_all(json)?;
        file.sync_all()?;
    }
    fs::rename(temp, target)
}

/// A temp file beside the target whose name differs on every call.
fn temp_path(target: &Path) -> PathBuf {
    let seq = WRITE_SEQ.fetch_add(1, Ordering::Relaxed);
    target.with_extension(format!("{seq}.tmp"))
}

/// Moves a file that will not be used next to the original instead of dropping
/// it. A rename that fails leaves the original in place, which is the safer
/// outcome, so the failure is logged and otherwise ignored.
fn set_aside(target: &Path) {
    let stamp = unix_seconds();
    let mut backup = target.with_file_name(format!("{FILE_NAME}.bak-{stamp}"));
    let mut suffix = 1;
    while backup.exists() {
        backup = target.with_file_name(format!("{FILE_NAME}.bak-{stamp}-{suffix}"));
        suffix += 1;
    }
    if let Err(error) = fs::rename(target, &backup) {
        eprintln!(
            "browser_links_backup_failed path={} error={error}",
            target.display()
        );
    }
}

fn unix_seconds() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or(0)
}

/// A structured `Err` string the frontend can parse.
fn failure(code: &str, message: impl Into<String>) -> String {
    serde_json::to_string(&BrowserError {
        code: code.to_string(),
        message: message.into(),
        detail: None,
    })
    .unwrap_or_else(|_| "browser-error".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicU32;

    static TEST_SEQ: AtomicU32 = AtomicU32::new(0);

    fn temp_dir(tag: &str) -> PathBuf {
        let seq = TEST_SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "wh-browser-links-{tag}-{}-{seq}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("the temp directory is creatable");
        dir
    }

    fn link(id: &str, url: &str, label: &str, created_at: i64) -> Link {
        Link {
            id: id.to_string(),
            url: url.to_string(),
            label: label.to_string(),
            created_at,
        }
    }

    fn shape(link: &Link) -> (String, String, String, i64) {
        (
            link.id.clone(),
            link.url.clone(),
            link.label.clone(),
            link.created_at,
        )
    }

    fn shapes(links: &[Link]) -> Vec<(String, String, String, i64)> {
        links.iter().map(shape).collect()
    }

    fn error_code(error: &str) -> String {
        serde_json::from_str::<serde_json::Value>(error)
            .ok()
            .and_then(|value| {
                value
                    .get("code")
                    .and_then(|code| code.as_str())
                    .map(str::to_string)
            })
            .unwrap_or_default()
    }

    fn has_temp_file(dir: &Path) -> bool {
        fs::read_dir(dir)
            .expect("the temp directory is readable")
            .filter_map(Result::ok)
            .any(|entry| entry.file_name().to_string_lossy().ends_with(".tmp"))
    }

    fn backup_files(dir: &Path) -> Vec<PathBuf> {
        fs::read_dir(dir)
            .expect("the temp directory is readable")
            .filter_map(Result::ok)
            .map(|entry| entry.path())
            .filter(|path| {
                path.file_name()
                    .is_some_and(|name| name.to_string_lossy().starts_with("links.json.bak-"))
            })
            .collect()
    }

    #[test]
    fn a_first_run_reads_an_empty_list_without_creating_a_file() {
        let dir = temp_dir("first-run");
        let file = load_in(&dir).expect("an absent file is not an error");
        assert_eq!(file.version, 1);
        assert!(file.links.is_empty());
        assert!(!file.recovered);
        assert!(!links_path_in(&dir).exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn saved_links_round_trip_through_the_file() {
        let dir = temp_dir("round-trip");
        let saved = save_in(
            &dir,
            vec![
                link("l_aaaaaa", "https://example.com/", "Example", 10),
                link("l_bbbbbb", "https://example.org/", "Other", 20),
            ],
        )
        .expect("the links are saved");

        let loaded = load_in(&dir).expect("the file is readable");
        assert_eq!(loaded.version, 1);
        assert!(!loaded.recovered);
        assert_eq!(shapes(&loaded.links), shapes(&saved.links));
        assert!(links_path_in(&dir).exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn saving_leaves_no_temp_file_behind_and_writes_no_recovered_flag() {
        let dir = temp_dir("atomic");
        save_in(
            &dir,
            vec![link("l_aaaaaa", "https://example.com/", "Example", 1)],
        )
        .expect("the link is saved");

        assert!(!has_temp_file(&dir));
        let text = fs::read_to_string(links_path_in(&dir)).expect("the file is readable");
        assert!(!text.contains("recovered"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_corrupt_file_is_set_aside_and_reported_as_recovered() {
        let dir = temp_dir("corrupt");
        fs::write(links_path_in(&dir), b"{ this is not json").expect("the corrupt file is written");

        let file = load_in(&dir).expect("a corrupt file is recovered, not fatal");
        assert!(file.recovered);
        assert_eq!(file.version, 1);
        assert!(file.links.is_empty());
        assert!(
            !links_path_in(&dir).exists(),
            "the original was moved aside"
        );
        assert_eq!(backup_files(&dir).len(), 1);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_newer_version_is_refused_without_touching_the_file() {
        let dir = temp_dir("newer-version");
        let target = links_path_in(&dir);
        let bytes = br#"{"version":2,"links":[],"future":true}"#;
        fs::write(&target, bytes).expect("the newer file is written");

        let error = load_in(&dir).expect_err("a newer version is refused");
        assert_eq!(error_code(&error), "unsupported-version");
        assert_eq!(fs::read(&target).expect("the file is readable"), bytes);
        assert!(backup_files(&dir).is_empty());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn missing_fields_fall_back_to_defaults() {
        let dir = temp_dir("defaults");
        fs::write(links_path_in(&dir), br#"{"version":0}"#).expect("the old file is written");

        let file = load_in(&dir).expect("an old file is tolerated");
        assert_eq!(file.version, 1);
        assert!(file.links.is_empty());
        assert!(!file.recovered);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn more_than_the_cap_is_refused_instead_of_truncated() {
        let dir = temp_dir("cap");
        let links: Vec<Link> = (0..=MAX_ENTRIES)
            .map(|index| {
                link(
                    &format!("l_{index:06x}"),
                    &format!("https://example.com/{index}"),
                    "Example",
                    index as i64,
                )
            })
            .collect();

        let error = save_in(&dir, links).expect_err("the list is too large");
        assert_eq!(error_code(&error), "invalid-input");
        assert!(!links_path_in(&dir).exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn generated_ids_are_unique_and_prefixed() {
        let dir = temp_dir("ids");
        let links: Vec<Link> = (0..100)
            .map(|index| link("", &format!("https://example.com/{index}"), "Example", 0))
            .collect();

        let saved = save_in(&dir, links).expect("the links are saved");
        let ids: HashSet<&str> = saved.links.iter().map(|link| link.id.as_str()).collect();
        assert_eq!(ids.len(), 100);
        for id in ids {
            assert!(id.starts_with("l_"));
            assert_eq!(id.len(), 8);
            assert!(id[2..]
                .chars()
                .all(|ch| ch.is_ascii_hexdigit() && !ch.is_ascii_uppercase()));
        }

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_empty_url_is_refused() {
        let dir = temp_dir("empty-url");
        let error = save_in(&dir, vec![link("", "   ", "Example", 0)])
            .expect_err("an empty URL is refused");
        assert_eq!(error_code(&error), "invalid-input");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_blank_label_falls_back_to_the_host() {
        let dir = temp_dir("label");
        let saved = save_in(&dir, vec![link("", "https://example.com/path", "   ", 0)])
            .expect("the link is saved");
        assert_eq!(saved.links[0].label, "example.com");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn links_are_returned_by_creation_time() {
        let dir = temp_dir("sort");
        let saved = save_in(
            &dir,
            vec![
                link("l_bbbbbb", "https://example.com/b", "B", 5),
                link("l_cccccc", "https://example.com/c", "C", 1),
                link("l_aaaaaa", "https://example.com/a", "A", 5),
            ],
        )
        .expect("the links are saved");

        let ids: Vec<&str> = saved.links.iter().map(|link| link.id.as_str()).collect();
        assert_eq!(ids, vec!["l_cccccc", "l_aaaaaa", "l_bbbbbb"]);

        let loaded = load_in(&dir).expect("the file is readable");
        assert_eq!(shapes(&loaded.links), shapes(&saved.links));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn removing_an_id_missing_from_the_file_is_not_an_error() {
        let dir = temp_dir("remove-missing");
        save_in(&dir, vec![link("l_aaaaaa", "https://example.com/", "A", 1)])
            .expect("the link is saved");

        let file = remove_in(&dir, "l_zzzzzz").expect("a missing id is tolerated");
        assert_eq!(file.links.len(), 1);

        let file = remove_in(&dir, "l_aaaaaa").expect("the link is removed");
        assert!(file.links.is_empty());

        let _ = fs::remove_dir_all(&dir);
    }
}
