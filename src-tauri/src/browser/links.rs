//! The bookmark store: `<data dir>/browser/links.json`.
//!
//! A bookmark is the body of a sidebar `kind: "link"` entry: the layout file
//! keeps only `{ id, link }`, and the sidebar fills in the URL, label and icon
//! from here. Deleting a bookmark therefore leaves the layout untouched — the
//! entry resolves to nothing until a bookmark with the same id comes back.
//!
//! # Timeline
//!
//! A0 freezes the DTOs; B2 owns the file I/O, the atomic write, the `.bak`
//! recovery and the 500-entry cap.

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Link {
    pub id: String,
    pub url: String,
    pub label: String,
    pub created_at: i64,
}

/// The whole file, with `recovered` telling a caller the original was
/// unreadable and has been set aside (it is never silently discarded).
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinksFile {
    pub version: u32,
    pub links: Vec<Link>,
    pub recovered: bool,
}

/// The saved bookmarks.
pub fn load() -> Result<LinksFile, String> {
    Err("browser-not-implemented".to_string())
}

/// Replaces the saved bookmarks.
pub fn save(_links: Vec<Link>) -> Result<LinksFile, String> {
    Err("browser-not-implemented".to_string())
}

/// Removes one bookmark by id. A missing id is not an error.
pub fn remove(_id: &str) -> Result<LinksFile, String> {
    Err("browser-not-implemented".to_string())
}
