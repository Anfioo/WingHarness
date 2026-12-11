//! The local-app store: `<data dir>/browser/apps.json`.
//!
//! A local app is an `.exe` or `.lnk` the user picked, with optional arguments
//! and a working directory. The file only ever holds absolute paths, so a path
//! restored from another machine can be dead: reads report `available` per
//! entry instead of dropping anything, and launching a dead path answers
//! `app-missing` without attempting to spawn.
//!
//! # Timeline
//!
//! A0 freezes the DTOs; B2 owns the file I/O, path validation and launching
//! (`.exe` through `Command::new`, `.lnk` through the system).

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalApp {
    pub id: String,
    pub label: String,
    pub path: String,
    pub args: Option<String>,
    pub workdir: Option<String>,
    pub icon: Option<String>,
}

/// One entry as the page draws it: the record plus whether its path exists.
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppView {
    pub app: LocalApp,
    pub available: bool,
}

/// The whole file, with `recovered` telling a caller the original was
/// unreadable and has been set aside (it is never silently discarded).
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppsView {
    pub version: u32,
    pub apps: Vec<AppView>,
    pub recovered: bool,
}

/// The saved apps, each with its `available` flag.
pub fn load() -> Result<AppsView, String> {
    Err("browser-not-implemented".to_string())
}

/// Adds or updates one app, keyed by its id.
pub fn save(_app: LocalApp) -> Result<AppsView, String> {
    Err("browser-not-implemented".to_string())
}

/// Removes one app by id. A missing id is not an error.
pub fn remove(_id: &str) -> Result<AppsView, String> {
    Err("browser-not-implemented".to_string())
}

/// Starts one app, refusing a missing path with `app-missing`.
pub fn launch(_id: &str) -> Result<(), String> {
    Err("browser-not-implemented".to_string())
}
