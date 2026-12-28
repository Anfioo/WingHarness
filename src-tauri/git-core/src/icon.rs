//! Automatic project icon detection for repositories.
//!
//! Adapted from Orca's repository icon autodetection:
//! <https://github.com/stablyai/orca> (`src/main/repository-icons/`).
//! The probe order mirrors it: a conventional image file in the worktree, an
//! icon href declared in an entry HTML/JSX file, the website named by
//! `package.json`'s homepage, and finally the GitHub owner's avatar.

use std::collections::HashSet;
use std::path::Path;

use base64::Engine;
use git2::Repository;

use crate::types::ProjectIcon;

/// Keep probe files small so a large asset cannot stall detection.
const MAX_ICON_BYTES: u64 = 256 * 1024;
const MAX_SOURCE_BYTES: u64 = 256 * 1024;
const MAX_PACKAGE_JSON_BYTES: u64 = 128 * 1024;
const MAX_DATA_URL_LENGTH: usize = 400 * 1024;

// Conventional icon locations, checked in order. Only image signatures are
// accepted, so an unrelated file at one of these paths is skipped.
const ICON_STEMS: &[&str] = &[
    "favicon",
    "public/favicon",
    "app/favicon",
    "app/icon",
    "src/favicon",
    "src/app/icon",
    "assets/favicon",
    "assets/icon",
    "static/favicon",
    "logo",
    "public/logo",
    "public/icon",
    "assets/logo",
    "src-tauri/icons/icon",
    "app-icon",
    "icon",
];

const ICON_EXTENSIONS: &[&str] = &[".png", ".webp", ".ico", ".svg", ".jpg", ".jpeg", ".gif"];

// Entry files that may declare their icon through a <link> tag or JSX props.
const ICON_SOURCE_FILES: &[&str] = &[
    "index.html",
    "public/index.html",
    "app/routes/__root.tsx",
    "src/routes/__root.tsx",
    "app/root.tsx",
    "src/root.tsx",
    "src/index.html",
];

const WEBSITE_HOSTS_TO_SKIP: &[&str] = &[
    "github.com",
    "www.github.com",
    "gitlab.com",
    "www.gitlab.com",
    "bitbucket.org",
    "www.bitbucket.org",
];

/// Answer the icon for one repository root, or `None` when nothing matches.
pub fn detect(root: &str) -> Option<ProjectIcon> {
    let path = Path::new(root);
    if !path.is_dir() {
        return None;
    }
    detect_file_icon(path)
        .or_else(|| package_homepage_icon(path))
        .or_else(|| github_avatar_icon(path))
}

fn read_bounded(path: &Path, limit: u64) -> Option<Vec<u8>> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > limit {
        return None;
    }
    let bytes = std::fs::read(path).ok()?;
    if bytes.len() as u64 > limit {
        return None;
    }
    Some(bytes)
}

fn image_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        return Some("image/png");
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    if bytes.len() >= 6 && (&bytes[0..6] == b"GIF87a" || &bytes[0..6] == b"GIF89a") {
        return Some("image/gif");
    }
    if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        return Some("image/jpeg");
    }
    if bytes.len() >= 4 && bytes[0] == 0 && bytes[1] == 0 && bytes[2] == 1 && bytes[3] == 0 {
        return Some("image/x-icon");
    }
    let start = bytes.iter().position(|b| !b.is_ascii_whitespace())?;
    let head = &bytes[start..bytes.len().min(start + 512)];
    let head = String::from_utf8_lossy(head).to_ascii_lowercase();
    if head.starts_with("<svg") || (head.starts_with("<?xml") && head.contains("<svg")) {
        return Some("image/svg+xml");
    }
    None
}

fn read_image_icon(root: &Path, relative_path: &str) -> Option<ProjectIcon> {
    let bytes = read_bounded(&root.join(relative_path), MAX_ICON_BYTES)?;
    let mime = image_mime(&bytes)?;
    let src = format!(
        "data:{mime};base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&bytes)
    );
    if src.len() > MAX_DATA_URL_LENGTH {
        return None;
    }
    Some(ProjectIcon {
        kind: "image".to_string(),
        src,
        source: "file".to_string(),
        label: relative_path.to_string(),
    })
}

fn detect_conventional_image_icon(root: &Path) -> Option<ProjectIcon> {
    for stem in ICON_STEMS {
        for extension in ICON_EXTENSIONS {
            let candidate = format!("{stem}{extension}");
            if let Some(icon) = read_image_icon(root, &candidate) {
                return Some(icon);
            }
        }
    }
    None
}

fn find_ci(haystack: &str, needle: &str, from: usize) -> Option<usize> {
    let h = haystack.as_bytes();
    let n = needle.as_bytes();
    if n.is_empty() || h.len() < n.len() || from > h.len() - n.len() {
        return None;
    }
    let mut i = from;
    while i + n.len() <= h.len() {
        if h[i..i + n.len()]
            .iter()
            .zip(n)
            .all(|(a, b)| a.to_ascii_lowercase() == *b)
        {
            return Some(i);
        }
        i += 1;
    }
    None
}

fn is_word_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_'
}

/// Parse `name=value` attributes out of the text after `<link`.
fn parse_tag_attributes(tag: &str) -> Vec<(String, String)> {
    let bytes = tag.as_bytes();
    let mut attrs = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        while i < bytes.len() && (bytes[i].is_ascii_whitespace() || bytes[i] == b'/') {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let start = i;
        while i < bytes.len()
            && !bytes[i].is_ascii_whitespace()
            && bytes[i] != b'='
            && bytes[i] != b'/'
            && bytes[i] != b'>'
        {
            i += 1;
        }
        let name = tag[start..i].to_ascii_lowercase();
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() || bytes[i] != b'=' {
            continue;
        }
        i += 1;
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let value = if bytes[i] == b'"' || bytes[i] == b'\'' {
            let quote = bytes[i];
            i += 1;
            let value_start = i;
            while i < bytes.len() && bytes[i] != quote {
                i += 1;
            }
            let value = &tag[value_start..i];
            if i < bytes.len() {
                i += 1;
            }
            value
        } else {
            let value_start = i;
            while i < bytes.len() && !bytes[i].is_ascii_whitespace() && bytes[i] != b'>' {
                i += 1;
            }
            &tag[value_start..i]
        };
        if !name.is_empty() {
            attrs.push((name, value.to_string()));
        }
    }
    attrs
}

fn extract_html_icon_href(source: &str) -> Option<String> {
    let mut from = 0;
    while let Some(start) = find_ci(source, "<link", from) {
        let after = start + 5;
        // `<link` must be a whole tag name.
        if source
            .as_bytes()
            .get(after)
            .is_some_and(|b| is_word_byte(*b))
        {
            from = after;
            continue;
        }
        let closing = find_ci(source, ">", after)?;
        let tag = &source[after..closing];
        let attrs = parse_tag_attributes(tag);
        let rel = attrs
            .iter()
            .find(|(name, _)| name == "rel")
            .map(|(_, value)| value.trim().to_ascii_lowercase());
        if matches!(rel.as_deref(), Some("icon") | Some("shortcut icon")) {
            if let Some((_, href)) = attrs.iter().find(|(name, _)| name == "href") {
                let href = href.trim();
                if !href.is_empty() {
                    return Some(href.to_string());
                }
            }
        }
        from = closing + 1;
    }
    None
}

/// Find `name: "value"` inside one object literal chunk.
fn find_object_prop_string(chunk: &str, name: &str) -> Option<String> {
    let bytes = chunk.as_bytes();
    let mut from = 0;
    while let Some(start) = find_ci(chunk, name, from) {
        let before_ok = start == 0 || !is_word_byte(bytes[start - 1]);
        let after = start + name.len();
        if !before_ok || bytes.get(after).is_some_and(|b| is_word_byte(*b)) {
            from = after;
            continue;
        }
        let mut i = after;
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if bytes.get(i) != Some(&b':') {
            from = after;
            continue;
        }
        i += 1;
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        match bytes.get(i) {
            Some(&quote) if quote == b'"' || quote == b'\'' => {
                i += 1;
                let value_start = i;
                while i < bytes.len() && bytes[i] != quote {
                    i += 1;
                }
                return Some(chunk[value_start..i].trim().to_string());
            }
            _ => {
                from = after;
            }
        }
    }
    None
}

fn extract_object_icon_href(source: &str) -> Option<String> {
    let mut start = 0;
    while start <= source.len() {
        let end = source[start..]
            .find('}')
            .map(|index| start + index)
            .unwrap_or(source.len());
        let chunk = &source[start..end];
        let rel = find_object_prop_string(chunk, "rel");
        if matches!(
            rel.as_deref()
                .map(|value| value.to_ascii_lowercase())
                .as_deref(),
            Some("icon") | Some("shortcut icon")
        ) {
            if let Some(href) = find_object_prop_string(chunk, "href") {
                if !href.is_empty() {
                    return Some(href);
                }
            }
        }
        if end == source.len() {
            break;
        }
        start = end + 1;
    }
    None
}

fn extract_icon_href(source: &str) -> Option<String> {
    extract_html_icon_href(source).or_else(|| extract_object_icon_href(source))
}

/// Turn an icon href into a safe worktree-relative path.
fn normalize_icon_href(href: &str) -> Option<(String, bool)> {
    let trimmed = href.trim();
    if trimmed.is_empty() || trimmed.starts_with("//") {
        return None;
    }
    // Reject anything with a URL scheme or a Windows drive prefix.
    if let Some(colon) = trimmed.find(':') {
        let prefix = &trimmed[..colon];
        let mut chars = prefix.chars();
        if chars.next().is_some_and(|c| c.is_ascii_alphabetic())
            && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.'))
        {
            return None;
        }
    }
    let root_relative = trimmed.starts_with('/');
    let path_only = trimmed.split(['?', '#']).next().unwrap_or("");
    let path_only = path_only.trim_start_matches('/').replace('\\', "/");
    let parts: Vec<&str> = path_only
        .split('/')
        .filter(|part| !part.is_empty() && *part != ".")
        .collect();
    // Repository-controlled hrefs must stay inside the worktree.
    if parts.is_empty() || parts.iter().any(|part| *part == "..") {
        return None;
    }
    Some((parts.join("/"), root_relative))
}

fn posix_dirname(path: &str) -> Option<&str> {
    let index = path.rfind('/')?;
    let dir = &path[..index];
    if dir.is_empty() {
        None
    } else {
        Some(dir)
    }
}

fn icon_href_candidates(href: &str, source_file: &str) -> Vec<String> {
    let Some((path, root_relative)) = normalize_icon_href(href) else {
        return Vec::new();
    };
    let mut candidates = Vec::new();
    let mut seen = HashSet::new();
    let mut push = |candidate: String| {
        if seen.insert(candidate.clone()) {
            candidates.push(candidate);
        }
    };
    if !root_relative {
        if let Some(dir) = posix_dirname(source_file) {
            push(format!("{dir}/{path}"));
        }
    }
    push(format!("public/{path}"));
    push(path);
    candidates
}

fn detect_declared_icon(root: &Path) -> Option<ProjectIcon> {
    for source_file in ICON_SOURCE_FILES {
        let Some(bytes) = read_bounded(&root.join(source_file), MAX_SOURCE_BYTES) else {
            continue;
        };
        let source = String::from_utf8_lossy(&bytes);
        let Some(href) = extract_icon_href(&source) else {
            continue;
        };
        for candidate in icon_href_candidates(&href, source_file) {
            if let Some(mut icon) = read_image_icon(root, &candidate) {
                icon.source = "declared".to_string();
                return Some(icon);
            }
        }
    }
    None
}

fn detect_file_icon(root: &Path) -> Option<ProjectIcon> {
    detect_conventional_image_icon(root).or_else(|| detect_declared_icon(root))
}

/// Website hostname from a homepage URL; only http(s) and plain hostnames pass.
fn website_host(raw_url: &str) -> Option<String> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return None;
    }
    let with_scheme = if trimmed.contains("://") {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    };
    let (scheme, rest) = with_scheme.split_once("://")?;
    if !scheme.eq_ignore_ascii_case("http") && !scheme.eq_ignore_ascii_case("https") {
        return None;
    }
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host_port = authority.rsplit('@').next().unwrap_or("");
    let host = host_port
        .split(':')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    if host.is_empty()
        || !host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
    {
        return None;
    }
    Some(host)
}

fn package_homepage_icon(root: &Path) -> Option<ProjectIcon> {
    let bytes = read_bounded(&root.join("package.json"), MAX_PACKAGE_JSON_BYTES)?;
    let text = String::from_utf8_lossy(&bytes);
    let text = text.strip_prefix('\u{feff}').unwrap_or(&text);
    let package: serde_json::Value = serde_json::from_str(text).ok()?;
    let homepage = package.get("homepage")?.as_str()?;
    let host = website_host(homepage)?;
    if WEBSITE_HOSTS_TO_SKIP.contains(&host.as_str()) {
        return None;
    }
    Some(ProjectIcon {
        kind: "image".to_string(),
        src: format!("https://www.google.com/s2/favicons?domain={host}&sz=64"),
        source: "favicon".to_string(),
        label: "Website favicon".to_string(),
    })
}

struct RemoteSlug {
    host: String,
    owner: String,
    repo: String,
}

fn valid_host(host: &str) -> bool {
    !host.is_empty()
        && host.len() <= 255
        && host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
        && !host.starts_with('.')
        && !host.ends_with('.')
}

fn parse_remote_slug(url: &str) -> Option<RemoteSlug> {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return None;
    }
    let (host, path) = if let Some((_, rest)) = trimmed.split_once("://") {
        // scheme://[user@]host[:port]/owner/repo
        let authority = rest.split('/').next().unwrap_or("");
        let host = authority
            .rsplit('@')
            .next()
            .unwrap_or("")
            .split(':')
            .next()
            .unwrap_or("")
            .to_ascii_lowercase();
        let path = rest.split_once('/').map(|(_, tail)| tail).unwrap_or("");
        (host, path)
    } else {
        // scp-like: user@host:owner/repo
        let (before, after) = trimmed.split_once(':')?;
        let host = before.rsplit('@').next()?.to_ascii_lowercase();
        (host, after)
    };
    if !valid_host(&host) {
        return None;
    }
    let path = path.split(['?', '#']).next().unwrap_or("");
    let parts: Vec<&str> = path.split('/').filter(|part| !part.is_empty()).collect();
    if parts.len() < 2 {
        return None;
    }
    let owner = parts[0];
    let repo = parts[1].strip_suffix(".git").unwrap_or(parts[1]);
    if repo.is_empty()
        || !owner
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
        || owner == "."
        || owner == ".."
    {
        return None;
    }
    Some(RemoteSlug {
        host,
        owner: owner.to_string(),
        repo: repo.to_string(),
    })
}

fn remote_url(repo: &Repository, name: &str) -> Option<String> {
    let remote = repo.find_remote(name).ok()?;
    let url = remote.url()?;
    Some(url.to_string())
}

fn github_avatar_icon(root: &Path) -> Option<ProjectIcon> {
    let repo = Repository::open(root).ok()?;
    let origin = parse_remote_slug(&remote_url(&repo, "origin")?)?;
    // Same-name forks use the parent avatar; renamed forks keep their own.
    let upstream = remote_url(&repo, "upstream").and_then(|url| parse_remote_slug(&url));
    let slug = match upstream {
        Some(parent) if !parent.repo.eq_ignore_ascii_case(&origin.repo) => origin,
        Some(parent) => parent,
        None => origin,
    };
    let host = if valid_host(&slug.host) {
        slug.host.as_str()
    } else {
        "github.com"
    };
    Some(ProjectIcon {
        kind: "image".to_string(),
        src: format!("https://{host}/{}.png?size=64", slug.owner),
        source: "github".to_string(),
        label: format!("{}/{}", slug.owner, slug.repo),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "git-core-icon-{}-{}-{}",
            name,
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    const PNG_BYTES: &[u8] = &[
        0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0, 0, 0, 0, 0,
    ];

    #[test]
    fn detects_conventional_png_as_data_uri() {
        let dir = temp_dir("png");
        std::fs::create_dir_all(dir.join("public")).unwrap();
        std::fs::write(dir.join("public/favicon.png"), PNG_BYTES).unwrap();
        let icon = detect(dir.to_str().unwrap()).unwrap();
        assert_eq!(icon.source, "file");
        assert_eq!(icon.label, "public/favicon.png");
        assert!(icon.src.starts_with("data:image/png;base64,"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn skips_files_that_are_not_images() {
        let dir = temp_dir("not-image");
        std::fs::write(dir.join("logo.png"), b"plain text").unwrap();
        assert!(detect(dir.to_str().unwrap()).is_none());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn follows_icon_link_in_entry_html() {
        let dir = temp_dir("html");
        std::fs::create_dir_all(dir.join("assets")).unwrap();
        std::fs::write(
            dir.join("index.html"),
            r#"<html><head><link rel="icon" href="/assets/site-icon.webp?v=2"></head></html>"#,
        )
        .unwrap();
        let webp = b"RIFF\x00\x00\x00\x00WEBP".to_vec();
        std::fs::write(dir.join("assets/site-icon.webp"), &webp).unwrap();
        let icon = detect(dir.to_str().unwrap()).unwrap();
        assert_eq!(icon.source, "declared");
        assert_eq!(icon.label, "assets/site-icon.webp");
        assert!(icon.src.starts_with("data:image/webp;base64,"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn follows_icon_link_from_jsx_object() {
        let dir = temp_dir("jsx");
        std::fs::create_dir_all(dir.join("public")).unwrap();
        std::fs::create_dir_all(dir.join("app/routes")).unwrap();
        std::fs::write(
            dir.join("app/routes/__root.tsx"),
            "export const links = () => [{ rel: \"icon\", href: '/brand.ico' }]",
        )
        .unwrap();
        // The .tsx entry lives under app/routes; its relative candidate walks up
        // only through the public/ fallback.
        std::fs::write(dir.join("public/brand.ico"), &[0u8, 0, 1, 0, 0, 0][..]).unwrap();
        let icon = detect(dir.to_str().unwrap()).unwrap();
        assert_eq!(icon.source, "declared");
        assert_eq!(icon.label, "public/brand.ico");
        assert!(icon.src.starts_with("data:image/x-icon;base64,"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn rejects_hrefs_leaving_the_worktree() {
        assert!(normalize_icon_href("../secret.png").is_none());
        assert!(normalize_icon_href("https://cdn.example.com/icon.png").is_none());
        assert!(normalize_icon_href("//cdn.example.com/icon.png").is_none());
        assert_eq!(
            normalize_icon_href("/assets/icon.png?v=1").unwrap(),
            ("assets/icon.png".to_string(), true)
        );
    }

    #[test]
    fn package_homepage_becomes_google_favicon() {
        let dir = temp_dir("homepage");
        std::fs::write(
            dir.join("package.json"),
            r#"{"name":"x","homepage":"https://example.com/docs"}"#,
        )
        .unwrap();
        let icon = detect(dir.to_str().unwrap()).unwrap();
        assert_eq!(icon.source, "favicon");
        assert_eq!(
            icon.src,
            "https://www.google.com/s2/favicons?domain=example.com&sz=64"
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn github_remote_becomes_owner_avatar() {
        let dir = temp_dir("github");
        let repo = Repository::init(&dir).unwrap();
        repo.remote("origin", "git@github.com:Anfioo/WingHarness.git")
            .unwrap();
        drop(repo);
        let icon = detect(dir.to_str().unwrap()).unwrap();
        assert_eq!(icon.source, "github");
        assert_eq!(icon.src, "https://github.com/Anfioo.png?size=64");
        assert_eq!(icon.label, "Anfioo/WingHarness");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn same_name_fork_uses_upstream_owner() {
        let dir = temp_dir("fork");
        let repo = Repository::init(&dir).unwrap();
        repo.remote("origin", "https://github.com/someone/WingHarness.git")
            .unwrap();
        repo.remote("upstream", "https://github.com/Anfioo/WingHarness.git")
            .unwrap();
        drop(repo);
        let icon = detect(dir.to_str().unwrap()).unwrap();
        assert_eq!(icon.src, "https://github.com/Anfioo.png?size=64");
        let _ = std::fs::remove_dir_all(dir);
    }
}
