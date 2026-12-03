//! The pre-commit checker over an asset tree.
//!
//! The checker reads every file a publish would upload — not the git diff, so
//! a file that is already tracked but holds a new secret is still caught. It
//! never aborts by itself: every rule reports findings, and
//! [`crate::assets::publish::publish`] decides whether a block stops the
//! publication. Ignored files are listed separately so the user can audit what
//! the publish is leaving behind.
//!
//! Rules are pluggable through [`CheckRule`]; this release only registers the
//! built-in rules and does not call an AI reviewer.

use std::fs;
use std::path::Path;
use std::sync::OnceLock;

use regex::Regex;

use crate::assets::{AgentSyncError, AgentSyncErrorCode, AssetKind, CheckFinding, CheckReport, Result};
use crate::security::secret_scan;

use super::tree;

/// Files above this size are reported as a warning instead of being read as
/// text. The real large-file transport lands in P3; the schema reserves it.
const LARGE_FILE_BYTES: u64 = 5 * 1024 * 1024;

/// One file handed to the rules.
pub struct CheckFile<'a> {
    /// Repo-relative path (`skills/web-search/SKILL.md`).
    pub path: &'a str,
    /// The file's own name, for name-based rules.
    pub name: &'a str,
    pub bytes: &'a [u8],
}

/// One built-in or future checker rule.
pub trait CheckRule {
    /// The stable rule name written into the report.
    fn rule(&self) -> &'static str;

    /// Findings for one file. A finding with `blocked: true` stops a publish
    /// unless the request allows secrets; the rest are warnings.
    fn check(&self, file: &CheckFile<'_>) -> Vec<CheckFinding>;
}

fn finding(file: &CheckFile<'_>, rule: &str, message: String, blocked: bool) -> CheckFinding {
    CheckFinding {
        path: file.path.to_string(),
        rule: rule.to_string(),
        message,
        blocked,
    }
}

/// `.env`, PEM/key files and SSH private keys never belong in a published
/// asset, whatever their content says.
pub struct SensitiveFileRule;

impl CheckRule for SensitiveFileRule {
    fn rule(&self) -> &'static str {
        "sensitive-file"
    }

    fn check(&self, file: &CheckFile<'_>) -> Vec<CheckFinding> {
        let name = file.name.to_ascii_lowercase();
        let sensitive = name == ".env"
            || name.starts_with(".env.")
            || name.ends_with(".pem")
            || name.ends_with(".key")
            || name.starts_with("id_rsa")
            || name.starts_with("id_dsa")
            || name.starts_with("id_ecdsa")
            || name.starts_with("id_ed25519");
        if sensitive {
            vec![finding(
                file,
                self.rule(),
                format!("{} is a credential-bearing file and is never published", file.name),
                true,
            )]
        } else {
            Vec::new()
        }
    }
}

/// The shared tripwire from `security::secret_scan`, applied per file.
pub struct SecretScanRule;

impl CheckRule for SecretScanRule {
    fn rule(&self) -> &'static str {
        "secret-scan"
    }

    fn check(&self, file: &CheckFile<'_>) -> Vec<CheckFinding> {
        let Ok(text) = std::str::from_utf8(file.bytes) else {
            return Vec::new();
        };
        if text.contains('\0') {
            return Vec::new();
        }
        secret_scan::scan(text)
            .into_iter()
            .map(|hit| {
                finding(
                    file,
                    hit.pattern,
                    format!("possible {} at line {}", hit.pattern, hit.line),
                    true,
                )
            })
            .collect()
    }
}

/// Binary and oversized files cannot be reviewed as text. Both are warnings:
/// the user may still publish them deliberately (a small icon, for example).
pub struct BinaryAndSizeRule;

impl CheckRule for BinaryAndSizeRule {
    fn rule(&self) -> &'static str {
        "binary-or-large"
    }

    fn check(&self, file: &CheckFile<'_>) -> Vec<CheckFinding> {
        let mut findings = Vec::new();
        if file.bytes.len() as u64 > LARGE_FILE_BYTES {
            findings.push(finding(
                file,
                self.rule(),
                format!(
                    "the file is {} bytes (over the {LARGE_FILE_BYTES}-byte limit) and is not uploaded in this release",
                    file.bytes.len()
                ),
                false,
            ));
            return findings;
        }
        let binary = file.bytes.contains(&0) || std::str::from_utf8(file.bytes).is_err();
        if binary {
            findings.push(finding(
                file,
                self.rule(),
                "binary file — secret rules were not applied to its content".to_string(),
                false,
            ));
        }
        findings
    }
}

/// Content that is suspicious without being conclusive: a password-shaped
/// assignment that is too short to trip the secret scan, or a long
/// random-looking token. Warnings only.
pub struct SuspiciousContentRule;

fn password_assignment() -> &'static Regex {
    static CELL: OnceLock<Regex> = OnceLock::new();
    CELL.get_or_init(|| {
        Regex::new(r"(?i)\b(?:password|passwd|pwd)\s*[:=]")
            .expect("the password-assignment pattern must compile")
    })
}

fn random_token() -> &'static Regex {
    static CELL: OnceLock<Regex> = OnceLock::new();
    CELL.get_or_init(|| {
        Regex::new(r"[A-Za-z0-9+/=_-]{40,}")
            .expect("the long-token pattern must compile")
    })
}

impl CheckRule for SuspiciousContentRule {
    fn rule(&self) -> &'static str {
        "suspicious-content"
    }

    fn check(&self, file: &CheckFile<'_>) -> Vec<CheckFinding> {
        let Ok(text) = std::str::from_utf8(file.bytes) else {
            return Vec::new();
        };
        let mut findings = Vec::new();
        for line in text.lines() {
            if password_assignment().is_match(line) {
                findings.push(finding(
                    file,
                    self.rule(),
                    "a password-shaped assignment was found; confirm it holds no credential"
                        .to_string(),
                    false,
                ));
                break;
            }
        }
        for line in text.lines() {
            if random_token().is_match(line) {
                findings.push(finding(
                    file,
                    self.rule(),
                    "a long random-looking string was found; confirm it is not a credential"
                        .to_string(),
                    false,
                ));
                break;
            }
        }
        findings
    }
}

fn builtin_rules() -> Vec<Box<dyn CheckRule>> {
    vec![
        Box::new(SensitiveFileRule),
        Box::new(SecretScanRule),
        Box::new(BinaryAndSizeRule),
        Box::new(SuspiciousContentRule),
    ]
}

fn internal(message: impl Into<String>) -> AgentSyncError {
    AgentSyncError::new(AgentSyncErrorCode::Internal, message)
}

/// Check every file a publish of `kind/id` would upload.
pub fn check_tree(root: &Path, kind: AssetKind, id: &str) -> Result<CheckReport> {
    let rules: Vec<Box<dyn CheckRule>> = builtin_rules();
    let borrowed: Vec<&dyn CheckRule> = rules.iter().map(|rule| rule.as_ref()).collect();
    check_with_rules(root, kind, id, &borrowed)
}

/// The pluggable entry: the built-in set is what [`check_tree`] registers, and
/// tests can pass a narrower set.
pub fn check_with_rules(
    root: &Path,
    kind: AssetKind,
    id: &str,
    rules: &[&dyn CheckRule],
) -> Result<CheckReport> {
    let collected = tree::collect(root, kind, id)?;

    let mut blocked = Vec::new();
    let mut warnings = Vec::new();
    let mut scanned = Vec::new();

    for file in &collected.files {
        let repo_path = tree::repo_relative(kind, id, &file.relative_path);
        let absolute = root.join(&repo_path);
        let bytes = match fs::read(&absolute) {
            Ok(bytes) => bytes,
            Err(source) => {
                blocked.push(CheckFinding {
                    path: repo_path.clone(),
                    rule: "unreadable".to_string(),
                    message: format!("cannot read the file for checking: {source}"),
                    blocked: true,
                });
                scanned.push(repo_path);
                continue;
            }
        };
        let name = absolute
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or(&file.relative_path);
        let input = CheckFile {
            path: &repo_path,
            name,
            bytes: &bytes,
        };
        for rule in rules {
            for found in rule.check(&input) {
                if found.blocked {
                    blocked.push(found);
                } else {
                    warnings.push(found);
                }
            }
        }
        scanned.push(repo_path);
    }

    scanned.sort();
    let mut ignored: Vec<String> = collected
        .excluded
        .iter()
        .map(|excluded| tree::repo_relative(kind, id, &excluded.path))
        .collect();
    ignored.sort();

    if scanned.is_empty() && blocked.is_empty() {
        return Err(internal(format!(
            "the {} asset {id} has no files to check",
            crate::assets::meta::kind_key(kind)
        )));
    }

    // MCP definitions can carry account passwords or tokens in `env`,
    // `command`, `args` or `url`. Scanning cannot promise to recognise them,
    // so the report always carries an explicit warning for MCP assets.
    if kind == AssetKind::Mcp {
        warnings.push(CheckFinding {
            path: tree::repo_relative(kind, id, &tree::entry_name(kind, id)),
            rule: "mcp-credentials".to_string(),
            message: "MCP definitions may contain account passwords or tokens in env, command, args or url; scanning cannot guarantee detection — review before publishing".to_string(),
            blocked: false,
        });
    }

    Ok(CheckReport {
        blocked,
        warnings,
        ignored,
        scanned,
    })
}
