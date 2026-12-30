//! The per-item rewrite rules applied after a restore.
//!
//! Every function reads one restored document, changes only the fields that
//! point at the old machine, and records the result on the plan. Existence
//! checks use the rewritten path, so a project that did not come along is
//! dropped instead of being pointed at a guess.

use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use super::json::{self, Loaded, MachinePaths};
use super::{item_applied, record, record_raw, RewritePlan};
use crate::models::BackupTier;

/// Build the JSON rewrite plan for every applied item that carries a path.
pub(crate) fn plan(plan: &mut RewritePlan) {
    let old_home = plan.manifest.source.home.clone();
    let new_home = plan.paths.home.to_string_lossy().into_owned();
    let machine = MachinePaths {
        old_data_dir: plan.manifest.source.data_dir.clone(),
        new_data_dir: plan.paths.data_dir.to_string_lossy().into_owned(),
        old_home: old_home.clone(),
        new_home: new_home.clone(),
    };
    let tier = plan.manifest.tier;

    if item_applied(plan, "core.config") {
        rewrite_config(plan, tier);
    }
    if item_applied(plan, "core.archive") {
        rewrite_archive(plan, &machine);
    }
    if item_applied(plan, "core.browser") {
        rewrite_browser_apps(plan, &machine);
    }
    if item_applied(plan, "core.terminal") {
        rewrite_terminal(plan, &machine);
    }
    if item_applied(plan, "core.projects") {
        rewrite_projects(plan, &old_home, &new_home);
    }
    if item_applied(plan, "workspace.db") {
        let renamed = rewrite_db_folders(plan, &old_home, &new_home);
        rewrite_db_sources(plan, &machine, &renamed);
    }
    if item_applied(plan, "workspace.git") {
        rewrite_git(plan, &machine);
    }
    if item_applied(plan, "workspace.svn") {
        rewrite_svn(plan, &old_home, &new_home);
    }
    if item_applied(plan, "content.mdRecent") {
        rewrite_md_recent(plan, &old_home, &new_home);
    }
    if item_applied(plan, "content.mdSession") {
        rewrite_md_session(plan, &old_home, &new_home);
    }
    if item_applied(plan, "dev.mise") {
        rewrite_mise(plan, &old_home, &new_home);
    }
    if item_applied(plan, "content.moinCategories") {
        rewrite_moin_categories(plan, &old_home, &new_home);
    }
    if item_applied(plan, "content.moinSettings") {
        rewrite_moin_settings(plan);
    }
    if item_applied(plan, "content.moinDb") {
        plan_moin_database(plan);
    }
    if item_applied(plan, "conn.servers") {
        rewrite_server_prefs(plan, &machine);
    }
    if item_applied(plan, "conn.frp") {
        rewrite_frp_runtimes(plan, &machine);
    }
    if item_applied(plan, "platform.argus") {
        rewrite_argus(plan);
    }
    if item_applied(plan, "workspace.api") {
        rewrite_api_workspace(plan, tier, &machine);
    }
    if item_applied(plan, "ai.agentSync") {
        rewrite_agent_sync(plan, &machine);
    }

    if item_applied(plan, "platform.clash") || item_applied(plan, "platform.clashProfiles") {
        plan.notes
            .push("the restored Clash controller port may already be in use".to_string());
    }
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

/// Read a target document, recording a note when it exists but does not parse.
pub(super) fn load(plan: &mut RewritePlan, path: &Path) -> Option<Value> {
    if let Some(existing) = plan.writes.iter().rev().find(|write| write.path == path) {
        return Some(existing.value.clone());
    }
    match json::load(path) {
        Loaded::Missing => None,
        Loaded::Invalid => {
            plan.notes.push(format!(
                "skipped {}: the file is not valid JSON",
                path.display()
            ));
            None
        }
        Loaded::Value(value) => Some(value),
    }
}

fn commit(
    plan: &mut RewritePlan,
    path: &Path,
    before: Value,
    value: Value,
    kind: &str,
    detail: &str,
) {
    if value != before {
        record(plan, kind, path, detail, value);
    }
}

// ---------------------------------------------------------------------------
// config.json
// ---------------------------------------------------------------------------

fn rewrite_config(plan: &mut RewritePlan, tier: BackupTier) {
    let path = plan.paths.data_dir.join("config.json");
    let Some(mut value) = load(plan, &path) else {
        return;
    };
    if !value.is_object() {
        plan.notes.push(format!(
            "skipped {}: the document is not an object",
            path.display()
        ));
        return;
    }
    let before = value.clone();

    match value.get_mut("codeg") {
        Some(Value::Object(codeg)) => {
            codeg.insert("repoPath".into(), json!("D:\\codeg"));
            codeg.insert("staticDir".into(), json!("D:\\codeg\\out"));
            codeg.insert(
                "serverPath".into(),
                json!("D:\\codeg\\src-tauri\\target\\debug\\codeg-server.exe"),
            );
            codeg.insert("dataDir".into(), json!(""));
        }
        _ => plan
            .notes
            .push("config.json has no codeg settings to reset".to_string()),
    }

    if let Some(Value::Object(ccs)) = value.get_mut("ccs") {
        ccs.insert("configDirs".into(), Value::Object(Map::new()));
    }

    if tier != BackupTier::Full {
        if let Some(Value::Object(proxy)) = value.get_mut("proxy") {
            let url = proxy
                .get("url")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string();
            if !url.is_empty() {
                let mut rewritten = crate::sanitize::strip_url_userinfo(&url);
                if proxy_host_is_loopback(&rewritten) {
                    rewritten.clear();
                    proxy.insert("mode".into(), json!("system"));
                }
                proxy.insert("url".into(), json!(rewritten));
            }
        }
    } else if value
        .get("proxy")
        .and_then(|proxy| proxy.get("url"))
        .and_then(Value::as_str)
        .map(|url| !url.trim().is_empty())
        .unwrap_or(false)
    {
        plan.notes
            .push("verify the proxy settings after the restore".to_string());
    }

    commit(
        plan,
        &path,
        before,
        value,
        "config",
        "reset machine-bound Codeg and CC Switch settings",
    );
}

/// Whether a proxy URL's host is this machine.
fn proxy_host_is_loopback(url: &str) -> bool {
    let Some(scheme_end) = url.find("://") else {
        return false;
    };
    let rest = &url[scheme_end + 3..];
    let authority = rest.split('/').next().unwrap_or(rest);
    let host_port = authority.rsplit('@').next().unwrap_or(authority);
    let host = if let Some(bracketed) = host_port.strip_prefix('[') {
        bracketed.split(']').next().unwrap_or(bracketed)
    } else {
        host_port.split(':').next().unwrap_or(host_port)
    };
    matches!(
        host.to_ascii_lowercase().as_str(),
        "127.0.0.1" | "localhost" | "::1"
    )
}

// ---------------------------------------------------------------------------
// archive/settings.json
// ---------------------------------------------------------------------------

fn rewrite_archive(plan: &mut RewritePlan, machine: &MachinePaths) {
    let path = plan.paths.data_dir.join("archive").join("settings.json");
    let Some(mut value) = load(plan, &path) else {
        return;
    };
    let before = value.clone();
    {
        let Some(object) = value.as_object_mut() else {
            plan.notes.push(format!(
                "skipped {}: the document is not an object",
                path.display()
            ));
            return;
        };
        if let Some(Value::String(raw)) = object.get("toolPath") {
            if !raw.trim().is_empty() {
                let rewritten = machine.rewrite(raw);
                let next = if Path::new(&rewritten).is_file() {
                    Value::String(rewritten)
                } else {
                    Value::Null
                };
                object.insert("toolPath".into(), next);
            }
        }
        if let Some(Value::String(raw)) = object.get("extractToDirectory") {
            if !raw.trim().is_empty() {
                let rewritten = machine.rewrite(raw);
                let next = if Path::new(&rewritten).is_dir() {
                    Value::String(rewritten)
                } else {
                    Value::Null
                };
                object.insert("extractToDirectory".into(), next);
            }
        }
    }
    commit(
        plan,
        &path,
        before,
        value,
        "archive-settings",
        "rewrote the archive tool path and extract folder",
    );
}

// ---------------------------------------------------------------------------
// terminal/terminal.json
// ---------------------------------------------------------------------------

fn rewrite_terminal(plan: &mut RewritePlan, machine: &MachinePaths) {
    let path = plan.paths.data_dir.join("terminal/terminal.json");
    let Some(mut value) = load(plan, &path) else {
        return;
    };
    let before = value.clone();
    let Some(Value::Array(profiles)) = value.get_mut("profiles") else {
        return;
    };
    for profile in profiles.iter_mut().filter_map(Value::as_object_mut) {
        rewrite_string_field(profile, "icon", machine);
        if let Some(Value::String(directory)) = profile.get_mut("startingDirectory") {
            // Environment references and relative paths resolve at launch.
            if Path::new(directory.as_str()).is_absolute() && !directory.contains('%') {
                let rewritten = machine.rewrite(directory);
                *directory = if Path::new(&rewritten).is_dir() {
                    rewritten
                } else {
                    String::new()
                };
            }
        }
        if let Some(Value::String(line)) = profile.get_mut("commandLine") {
            let (executable, args) = crate::sanitize::terminal_command(line);
            let rewritten = machine.rewrite(executable.trim_matches('"'));
            if rewritten != executable.trim_matches('"') {
                *line = if executable.starts_with('"') || rewritten.contains(char::is_whitespace) {
                    format!("\"{rewritten}\"{args}")
                } else {
                    format!("{rewritten}{args}")
                };
            }
        }
    }
    commit(
        plan,
        &path,
        before,
        value,
        "terminal-settings",
        "rewrote terminal program, icon and working directory paths",
    );
}

// ---------------------------------------------------------------------------
// browser/apps.json
// ---------------------------------------------------------------------------

fn rewrite_browser_apps(plan: &mut RewritePlan, machine: &MachinePaths) {
    let path = plan.paths.data_dir.join("browser").join("apps.json");
    let Some(mut value) = load(plan, &path) else {
        return;
    };
    let before = value.clone();
    {
        let Some(object) = value.as_object_mut() else {
            plan.notes.push(format!(
                "skipped {}: the document is not an object",
                path.display()
            ));
            return;
        };
        if let Some(Value::Array(apps)) = object.get_mut("apps") {
            for app in apps.iter_mut() {
                let Some(app) = app.as_object_mut() else {
                    continue;
                };
                if let Some(Value::String(raw)) = app.get("path") {
                    let rewritten = machine.rewrite(raw);
                    app.insert("path".into(), Value::String(rewritten));
                }
                if let Some(Value::String(raw)) = app.get("workdir") {
                    if !raw.trim().is_empty() {
                        let rewritten = machine.rewrite(raw);
                        let next = if Path::new(&rewritten).is_dir() {
                            Value::String(rewritten)
                        } else {
                            Value::Null
                        };
                        app.insert("workdir".into(), next);
                    }
                }
            }
        }
    }
    commit(
        plan,
        &path,
        before,
        value,
        "browser-apps",
        "rewrote the local browser application paths",
    );
}

// ---------------------------------------------------------------------------
// projects.json
// ---------------------------------------------------------------------------

fn rewrite_projects(plan: &mut RewritePlan, old_home: &str, new_home: &str) {
    let path = plan.paths.data_dir.join("projects.json");
    let Some(mut value) = load(plan, &path) else {
        return;
    };
    let before = value.clone();
    let Some(object) = value.as_object_mut() else {
        plan.notes.push(format!(
            "skipped {}: the document is not an object",
            path.display()
        ));
        return;
    };

    let mut kept_keys = BTreeSet::new();
    let mut surviving: Vec<String> = Vec::new();
    let mut dropped = 0usize;

    if let Some(Value::Array(recent)) = object.get_mut("recent") {
        let original = std::mem::take(recent);
        for mut entry in original {
            let Some(entry_object) = entry.as_object_mut() else {
                dropped += 1;
                continue;
            };
            let Some(raw) = entry_object
                .get("path")
                .and_then(Value::as_str)
                .map(str::to_owned)
            else {
                dropped += 1;
                continue;
            };
            let rewritten = json::rewrite_path(&raw, old_home, new_home);
            if !Path::new(&rewritten).is_dir()
                || !kept_keys.insert(json::normalized_key(&rewritten))
            {
                dropped += 1;
                continue;
            }
            entry_object.insert("path".into(), json!(rewritten.clone()));
            surviving.push(rewritten);
            recent.push(entry);
        }
    }

    if let Some(active) = object.get("active").and_then(Value::as_str) {
        let rewritten = json::rewrite_path(active, old_home, new_home);
        let next = if kept_keys.contains(&json::normalized_key(&rewritten)) {
            rewritten
        } else {
            surviving.first().cloned().unwrap_or_default()
        };
        object.insert("active".into(), json!(next));
    }

    if dropped > 0 {
        plan.notes.push(format!(
            "removed {dropped} recent projects that no longer exist"
        ));
    }
    commit(
        plan,
        &path,
        before,
        value,
        "projects",
        "rewrote and filtered the recent project list",
    );
}

// ---------------------------------------------------------------------------
// db/projects/<slug>-<hash>
// ---------------------------------------------------------------------------

fn rewrite_db_folders(
    plan: &mut RewritePlan,
    old_home: &str,
    new_home: &str,
) -> std::collections::BTreeMap<String, String> {
    let mut renamed = std::collections::BTreeMap::new();
    let Some(old_projects) = plan.old_projects.clone() else {
        plan.notes.push(
            "project workspace folders were not recomputed: the archive has no project list"
                .to_string(),
        );
        return renamed;
    };

    let projects_dir = plan.paths.data_dir.join("db").join("projects");

    let mut handled = BTreeSet::new();
    for entry in &old_projects.recent {
        let old_root = entry.path.trim();
        if old_root.is_empty() {
            continue;
        }
        let old_folder = json::project_folder(old_root);
        if !handled.insert(old_folder.clone()) {
            continue;
        }
        let source = projects_dir.join(&old_folder);
        if !source.is_dir() {
            continue;
        }

        let new_root = json::rewrite_path(old_root, old_home, new_home);
        if !Path::new(&new_root).is_dir() {
            plan.notes.push(format!(
                "skipped project workspace {old_folder}: the rewritten project root does not exist"
            ));
            continue;
        }

        let new_folder = json::project_folder(&new_root);
        if new_folder == old_folder {
            continue;
        }
        let target = projects_dir.join(&new_folder);
        if target.exists() {
            plan.notes.push(format!(
                "kept project workspace {old_folder}: {new_folder} already exists"
            ));
            continue;
        }
        plan.actions.push(super::RewriteAction {
            kind: "db-folder".to_string(),
            target: target.display().to_string(),
            detail: format!("rename {old_folder} to {new_folder}"),
        });
        plan.renames.push(super::RewriteRename {
            from: source,
            to: target,
        });
        renamed.insert(old_folder, new_folder);
    }
    renamed
}

// ---------------------------------------------------------------------------
// db/data-sources.toml
// ---------------------------------------------------------------------------

fn rewrite_db_sources(
    plan: &mut RewritePlan,
    machine: &MachinePaths,
    renamed: &std::collections::BTreeMap<String, String>,
) {
    let db_dir = plan.paths.data_dir.join("db");
    let global = db_dir.join("data-sources.toml");
    rewrite_data_sources_toml(plan, &global, &global, machine);

    let projects_dir = db_dir.join("projects");
    let Ok(entries) = fs::read_dir(&projects_dir) else {
        return;
    };
    let mut folders: Vec<String> = entries
        .flatten()
        .filter(|entry| entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false))
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .collect();
    folders.sort();
    for folder in folders {
        let final_folder = renamed
            .get(&folder)
            .cloned()
            .unwrap_or_else(|| folder.clone());
        let source = projects_dir.join(&folder).join("data-sources.toml");
        let target = projects_dir.join(&final_folder).join("data-sources.toml");
        rewrite_data_sources_toml(plan, &source, &target, machine);
    }
}

fn rewrite_data_sources_toml(
    plan: &mut RewritePlan,
    source: &Path,
    target: &Path,
    machine: &MachinePaths,
) {
    let bytes = match fs::read(source) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return,
        Err(error) => {
            plan.notes.push(format!(
                "skipped {}: the file cannot be read ({error})",
                source.display()
            ));
            return;
        }
    };
    let Ok(text) = String::from_utf8(bytes) else {
        plan.notes.push(format!(
            "skipped {}: the file is not valid UTF-8",
            source.display()
        ));
        return;
    };
    let mut value: toml::Value = match toml::from_str(&text) {
        Ok(value) => value,
        Err(error) => {
            plan.notes.push(format!(
                "skipped {}: the file is not valid TOML ({error})",
                source.display()
            ));
            return;
        }
    };
    let before = value.clone();
    if let Some(list) = value
        .get_mut("data-source")
        .and_then(toml::Value::as_array_mut)
    {
        for table in list.iter_mut().filter_map(toml::Value::as_table_mut) {
            if let Some(toml::Value::String(raw)) = table.get("file") {
                if !raw.trim().is_empty() {
                    let rewritten = machine.rewrite(raw);
                    table.insert("file".into(), toml::Value::String(rewritten));
                }
            }
            for key in ["sslCaFile", "sslCertFile", "sslKeyFile"] {
                if let Some(toml::Value::String(raw)) = table.get(key) {
                    if !raw.trim().is_empty() {
                        let rewritten = machine.rewrite(raw);
                        let next = if Path::new(&rewritten).is_file() {
                            rewritten
                        } else {
                            String::new()
                        };
                        table.insert(key.into(), toml::Value::String(next));
                    }
                }
            }
        }
    }
    if value == before {
        return;
    }
    let serialized = match toml::to_string_pretty(&value) {
        Ok(serialized) => serialized,
        Err(error) => {
            plan.notes.push(format!(
                "skipped {}: the document cannot be encoded ({error})",
                source.display()
            ));
            return;
        }
    };
    record_raw(
        plan,
        "db-sources",
        target,
        "rewrote the database source file paths",
        serialized.into_bytes(),
    );
}

// ---------------------------------------------------------------------------
// .git-repo
// ---------------------------------------------------------------------------

fn rewrite_git(plan: &mut RewritePlan, machine: &MachinePaths) {
    let dir = plan.paths.data_dir.join(".git-repo");
    let old_home = machine.old_home.as_str();
    let new_home = machine.new_home.as_str();
    rewrite_git_settings(plan, &dir, old_home, new_home);
    rewrite_git_tabs(plan, &dir, old_home, new_home);
    rewrite_git_shortcuts(plan, &dir, old_home, new_home);
    rewrite_git_prefs(plan, &dir, old_home, new_home);
    rewrite_git_identity(plan, &dir, old_home, new_home);
    rewrite_git_drafts(plan, &dir, old_home, new_home);
    rewrite_git_ai(plan, &dir, machine);
    rewrite_recent_repositories(plan, &dir, old_home, new_home);
    rewrite_project_icons(plan, &dir, machine);
}

fn rewrite_project_icons(plan: &mut RewritePlan, dir: &Path, machine: &MachinePaths) {
    let path = dir.join("project-icons.json");
    let Some(mut value) = load(plan, &path) else {
        return;
    };
    let before = value.clone();
    if let Some(Value::Object(entries)) = value.get_mut("entries") {
        for (root, entry) in std::mem::take(entries) {
            entries.entry(machine.rewrite(&root)).or_insert(entry);
        }
    }
    if let Some(Value::Array(roots)) = value.get_mut("suppressed") {
        for root in roots {
            if let Value::String(raw) = root {
                *raw = machine.rewrite(raw);
            }
        }
    }
    commit(
        plan,
        &path,
        before,
        value,
        "project-icons",
        "rewrote project icon paths and hidden icons",
    );
}

fn rewrite_git_settings(plan: &mut RewritePlan, dir: &Path, old_home: &str, new_home: &str) {
    let path = dir.join("git-settings.json");
    let Some(mut value) = load(plan, &path) else {
        return;
    };
    let before = value.clone();
    {
        let state = json::state_mut(&mut value);
        let Some(object) = state.as_object_mut() else {
            plan.notes.push(format!(
                "skipped {}: the state is not an object",
                path.display()
            ));
            return;
        };

        if let Some(raw) = object
            .get("worktreeRoot")
            .and_then(Value::as_str)
            .map(str::to_owned)
        {
            let rewritten = json::rewrite_path(&raw, old_home, new_home);
            let next = if Path::new(&rewritten).is_dir() {
                json!(rewritten)
            } else {
                Value::Null
            };
            object.insert("worktreeRoot".into(), next);
        }

        if let Some(Value::Object(groups)) = object.get_mut("repoGroupOf") {
            let original = std::mem::take(groups);
            for (key, group) in original {
                let rewritten = json::rewrite_path(&key, old_home, new_home);
                if Path::new(&rewritten).is_dir() && !groups.contains_key(&rewritten) {
                    groups.insert(rewritten, group);
                }
            }
        }
    }
    commit(
        plan,
        &path,
        before,
        value,
        "git-settings",
        "rewrote the worktree root and repository groups",
    );
}

fn rewrite_git_tabs(plan: &mut RewritePlan, dir: &Path, old_home: &str, new_home: &str) {
    let path = dir.join("git-repo-tabs.json");
    let Some(mut value) = load(plan, &path) else {
        return;
    };
    let before = value.clone();
    {
        let state = json::state_mut(&mut value);
        let Some(object) = state.as_object_mut() else {
            plan.notes.push(format!(
                "skipped {}: the state is not an object",
                path.display()
            ));
            return;
        };

        // Rewrite the worktree mapping first: a worktree tab is kept only when
        // its main repository still exists.
        let mut worktrees = BTreeSet::new();
        if let Some(Value::Object(mains)) = object.get_mut("worktreeMains") {
            let original = std::mem::take(mains);
            for (worktree, main) in original {
                let Some(main) = main.as_str() else {
                    continue;
                };
                let rewritten_worktree = json::rewrite_path(&worktree, old_home, new_home);
                let rewritten_main = json::rewrite_path(main, old_home, new_home);
                if !Path::new(&rewritten_main).is_dir() {
                    plan.notes.push(format!(
                        "dropped worktree tab {rewritten_worktree}: its main repository does not exist"
                    ));
                    continue;
                }
                worktrees.insert(json::normalized_key(&rewritten_worktree));
                mains.insert(rewritten_worktree, Value::String(rewritten_main));
            }
        }

        if let Some(Value::Array(tabs)) = object.get_mut("tabs") {
            let original = std::mem::take(tabs);
            let mut seen = BTreeSet::new();
            for entry in original {
                let Some(raw) = entry.as_str() else {
                    continue;
                };
                let rewritten = json::rewrite_path(raw, old_home, new_home);
                if Path::new(&rewritten).is_dir() && seen.insert(json::normalized_key(&rewritten)) {
                    tabs.push(Value::String(rewritten));
                }
            }
        }

        if let Some(Value::Array(tabs)) = object.get_mut("worktreeTabs") {
            let original = std::mem::take(tabs);
            let mut seen = BTreeSet::new();
            for entry in original {
                let Some(raw) = entry.as_str() else {
                    continue;
                };
                let rewritten = json::rewrite_path(raw, old_home, new_home);
                let key = json::normalized_key(&rewritten);
                if worktrees.contains(&key) {
                    if seen.insert(key) {
                        tabs.push(Value::String(rewritten));
                    }
                } else {
                    plan.notes.push(format!(
                        "dropped worktree tab {rewritten}: its main repository does not exist"
                    ));
                }
            }
        }
    }
    commit(
        plan,
        &path,
        before,
        value,
        "git-repo-tabs",
        "rewrote the open repository tabs",
    );
}

fn rewrite_git_shortcuts(plan: &mut RewritePlan, dir: &Path, old_home: &str, new_home: &str) {
    let path = dir.join("git-repo-shortcuts.json");
    let Some(mut value) = load(plan, &path) else {
        return;
    };
    let before = value.clone();
    {
        let state = json::state_mut(&mut value);
        let Some(object) = state.as_object_mut() else {
            return;
        };
        if let Some(Value::Object(shortcuts)) = object.get_mut("repoShortcuts") {
            let original = std::mem::take(shortcuts);
            for (key, shortcut) in original {
                let rewritten = json::rewrite_path(&key, old_home, new_home);
                if Path::new(&rewritten).is_dir() && !shortcuts.contains_key(&rewritten) {
                    shortcuts.insert(rewritten, shortcut);
                }
            }
        }
    }
    commit(
        plan,
        &path,
        before,
        value,
        "git-repo-shortcuts",
        "rewrote the repository shortcuts",
    );
}

fn rewrite_git_prefs(plan: &mut RewritePlan, dir: &Path, old_home: &str, new_home: &str) {
    let path = dir.join("git-repository-prefs.json");
    let Some(mut value) = load(plan, &path) else {
        return;
    };
    let before = value.clone();
    {
        let state = json::state_mut(&mut value);
        let Some(object) = state.as_object_mut() else {
            return;
        };
        if let Some(raw) = object
            .get("cloneRoot")
            .and_then(Value::as_str)
            .map(str::to_owned)
        {
            let rewritten = json::rewrite_path(&raw, old_home, new_home);
            let next = if Path::new(&rewritten).is_dir() {
                json!(rewritten)
            } else {
                Value::Null
            };
            object.insert("cloneRoot".into(), next);
        }
    }
    commit(
        plan,
        &path,
        before,
        value,
        "git-repository-prefs",
        "rewrote the clone root",
    );
}

fn rewrite_git_identity(plan: &mut RewritePlan, dir: &Path, old_home: &str, new_home: &str) {
    let path = dir.join("git-identity.json");
    let Some(mut value) = load(plan, &path) else {
        return;
    };
    let before = value.clone();
    {
        let state = json::state_mut(&mut value);
        let Some(object) = state.as_object_mut() else {
            return;
        };
        if let Some(raw) = object
            .get("sshKeyPath")
            .and_then(Value::as_str)
            .map(str::to_owned)
        {
            let rewritten = json::rewrite_path(&raw, old_home, new_home);
            let next = if raw.trim().is_empty() || Path::new(&rewritten).is_file() {
                Value::String(rewritten)
            } else {
                Value::String(String::new())
            };
            object.insert("sshKeyPath".into(), next);
        }
    }
    commit(
        plan,
        &path,
        before,
        value,
        "git-identity",
        "rewrote the SSH key path",
    );
}

fn rewrite_git_drafts(plan: &mut RewritePlan, dir: &Path, old_home: &str, new_home: &str) {
    let path = dir.join("git-commit-drafts.json");
    let Some(mut value) = load(plan, &path) else {
        return;
    };
    let before = value.clone();
    let mut dropped = 0usize;
    {
        let state = json::state_mut(&mut value);
        let Some(object) = state.as_object_mut() else {
            return;
        };
        if let Some(Value::Object(drafts)) = object.get_mut("drafts") {
            let original = std::mem::take(drafts);
            for (key, draft) in original {
                let rewritten = json::rewrite_path(&key, old_home, new_home);
                if drafts.contains_key(&rewritten) {
                    dropped += 1;
                    continue;
                }
                drafts.insert(rewritten, draft);
            }
        }
    }
    if dropped > 0 {
        plan.notes.push(format!(
            "dropped {dropped} duplicate commit drafts after the path rewrite"
        ));
    }
    commit(
        plan,
        &path,
        before,
        value,
        "git-commit-drafts",
        "rewrote the draft commit messages",
    );
}

fn rewrite_git_ai(plan: &mut RewritePlan, dir: &Path, machine: &MachinePaths) {
    let path = dir.join("git-ai.json");
    let Some(mut value) = load(plan, &path) else {
        return;
    };
    let before = value.clone();
    {
        let state = json::state_mut(&mut value);
        let Some(object) = state.as_object_mut() else {
            plan.notes.push(format!(
                "skipped {}: the state is not an object",
                path.display()
            ));
            return;
        };
        if let Some(Value::Object(ai)) = object.get_mut("ai") {
            if let Some(Value::String(raw)) = ai.get("cliPath") {
                let rewritten = machine.rewrite(raw);
                let next = if Path::new(&rewritten).is_file() {
                    rewritten
                } else {
                    String::new()
                };
                ai.insert("cliPath".into(), Value::String(next));
            }
        }
        if let Some(Value::Array(agents)) = object.get_mut("cliAgents") {
            let original = std::mem::take(agents);
            for mut agent in original {
                let Some(agent_object) = agent.as_object_mut() else {
                    continue;
                };
                let Some(raw) = agent_object
                    .get("path")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
                else {
                    continue;
                };
                let rewritten = machine.rewrite(&raw);
                if !Path::new(&rewritten).is_file() {
                    continue;
                }
                agent_object.insert("path".into(), Value::String(rewritten));
                agents.push(agent);
            }
        }
    }
    commit(
        plan,
        &path,
        before,
        value,
        "git-ai",
        "rewrote the AI CLI paths in the Git AI settings",
    );
}

fn rewrite_recent_repositories(plan: &mut RewritePlan, dir: &Path, old_home: &str, new_home: &str) {
    let path = dir.join("recent-repositories.json");
    let Some(mut value) = load(plan, &path) else {
        return;
    };
    let before = value.clone();
    let Some(items) = value.as_array_mut() else {
        plan.notes.push(format!(
            "skipped {}: the document is not a list",
            path.display()
        ));
        return;
    };
    let original = std::mem::take(items);
    let mut seen = BTreeSet::new();
    for mut entry in original {
        let Some(object) = entry.as_object_mut() else {
            continue;
        };
        let Some(raw) = object
            .get("path")
            .and_then(Value::as_str)
            .map(str::to_owned)
        else {
            continue;
        };
        let rewritten = json::rewrite_path(&raw, old_home, new_home);
        if !Path::new(&rewritten).is_dir() || !seen.insert(json::normalized_key(&rewritten)) {
            continue;
        }
        object.insert("path".into(), json!(rewritten));
        items.push(entry);
    }
    commit(
        plan,
        &path,
        before,
        value,
        "recent-repositories",
        "rewrote and filtered the recent repositories",
    );
}

// ---------------------------------------------------------------------------
// .svn-workspace
// ---------------------------------------------------------------------------

fn rewrite_svn(plan: &mut RewritePlan, old_home: &str, new_home: &str) {
    let dir = plan.paths.data_dir.join(".svn-workspace");
    rewrite_svn_settings(plan, &dir);
    rewrite_svn_recent(plan, &dir, old_home, new_home);
    rewrite_svn_stashes(plan, &dir, old_home, new_home);
    rewrite_svn_drafts(plan, &dir, old_home, new_home);
}

fn rewrite_svn_settings(plan: &mut RewritePlan, dir: &Path) {
    let path = dir.join("svn-settings.json");
    let Some(mut value) = load(plan, &path) else {
        return;
    };
    let before = value.clone();
    {
        let state = json::state_mut(&mut value);
        if let Some(object) = state.as_object_mut() {
            if object
                .get("svnPath")
                .and_then(Value::as_str)
                .map(|path| !path.trim().is_empty())
                .unwrap_or(false)
            {
                object.insert("svnPath".into(), json!(""));
            }
        }
    }
    commit(
        plan,
        &path,
        before,
        value,
        "svn-settings",
        "cleared the stored svn executable path",
    );
}

fn rewrite_svn_recent(plan: &mut RewritePlan, dir: &Path, old_home: &str, new_home: &str) {
    let path = dir.join("recent-workspaces.json");
    let Some(mut value) = load(plan, &path) else {
        return;
    };
    let before = value.clone();
    let Some(items) = value.as_array_mut() else {
        plan.notes.push(format!(
            "skipped {}: the document is not a list",
            path.display()
        ));
        return;
    };
    let original = std::mem::take(items);
    let mut seen = BTreeSet::new();
    for mut entry in original {
        let Some(object) = entry.as_object_mut() else {
            continue;
        };
        let Some(raw) = object
            .get("path")
            .and_then(Value::as_str)
            .map(str::to_owned)
        else {
            continue;
        };
        let rewritten = json::rewrite_path(&raw, old_home, new_home);
        if !Path::new(&rewritten).is_dir() || !seen.insert(json::normalized_key(&rewritten)) {
            continue;
        }
        object.insert("path".into(), json!(rewritten));
        items.push(entry);
    }
    commit(
        plan,
        &path,
        before,
        value,
        "recent-workspaces",
        "rewrote and filtered the recent SVN working copies",
    );
}

fn rewrite_svn_stashes(plan: &mut RewritePlan, dir: &Path, old_home: &str, new_home: &str) {
    let path = dir.join("svn-stashes.json");
    let Some(mut value) = load(plan, &path) else {
        return;
    };
    let before = value.clone();
    {
        let state = json::state_mut(&mut value);
        if let Some(object) = state.as_object_mut() {
            if let Some(Value::Array(entries)) = object.get_mut("entries") {
                for entry in entries.iter_mut() {
                    let Some(entry_object) = entry.as_object_mut() else {
                        continue;
                    };
                    if let Some(raw) = entry_object
                        .get("workspacePath")
                        .and_then(Value::as_str)
                        .map(str::to_owned)
                    {
                        let rewritten = json::rewrite_path(&raw, old_home, new_home);
                        entry_object.insert("workspacePath".into(), json!(rewritten));
                    }
                }
            }
        }
    }
    // Stashes hold the only copy of the patch, so an entry whose workspace is
    // gone is kept rather than dropped.
    commit(
        plan,
        &path,
        before,
        value,
        "svn-stashes",
        "rewrote the stash working-copy paths",
    );
}

fn rewrite_svn_drafts(plan: &mut RewritePlan, dir: &Path, old_home: &str, new_home: &str) {
    let path = dir.join("svn-commit-draft.json");
    let Some(mut value) = load(plan, &path) else {
        return;
    };
    let before = value.clone();
    {
        let state = json::state_mut(&mut value);
        if let Some(object) = state.as_object_mut() {
            if let Some(Value::Object(drafts)) = object.get_mut("drafts") {
                let original = std::mem::take(drafts);
                for (key, draft) in original {
                    let rewritten = json::rewrite_path(&key, old_home, new_home);
                    if !drafts.contains_key(&rewritten) {
                        drafts.insert(rewritten, draft);
                    }
                }
            }
        }
    }
    commit(
        plan,
        &path,
        before,
        value,
        "svn-commit-draft",
        "rewrote the draft commit messages",
    );
}

// ---------------------------------------------------------------------------
// md-editor
// ---------------------------------------------------------------------------

fn rewrite_md_recent(plan: &mut RewritePlan, old_home: &str, new_home: &str) {
    let path = plan.paths.data_dir.join("md-editor").join("recent.json");
    let Some(mut value) = load(plan, &path) else {
        return;
    };
    let before = value.clone();
    {
        let Some(object) = value.as_object_mut() else {
            plan.notes.push(format!(
                "skipped {}: the document is not an object",
                path.display()
            ));
            return;
        };
        if let Some(Value::Array(entries)) = object.get_mut("entries") {
            let original = std::mem::take(entries);
            let mut seen = BTreeSet::new();
            for mut entry in original {
                let Some(entry_object) = entry.as_object_mut() else {
                    continue;
                };
                let Some(raw) = entry_object
                    .get("path")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
                else {
                    continue;
                };
                let rewritten = json::rewrite_path(&raw, old_home, new_home);
                if !Path::new(&rewritten).is_file()
                    || !seen.insert(json::normalized_key(&rewritten))
                {
                    continue;
                }
                entry_object.insert("path".into(), json!(rewritten));
                entries.push(entry);
            }
        }
    }
    commit(
        plan,
        &path,
        before,
        value,
        "md-editor-recent",
        "rewrote and filtered the recently opened documents",
    );
}

fn rewrite_md_session(plan: &mut RewritePlan, old_home: &str, new_home: &str) {
    let path = plan.paths.data_dir.join("md-editor").join("session.json");
    let Some(mut value) = load(plan, &path) else {
        return;
    };
    let before = value.clone();
    {
        let Some(object) = value.as_object_mut() else {
            plan.notes.push(format!(
                "skipped {}: the document is not an object",
                path.display()
            ));
            return;
        };

        let mut kept: Vec<String> = Vec::new();
        if let Some(Value::Array(tabs)) = object.get_mut("tabs") {
            let original = std::mem::take(tabs);
            let mut seen = BTreeSet::new();
            for mut tab in original {
                let Some(tab_object) = tab.as_object_mut() else {
                    continue;
                };
                let Some(raw) = tab_object
                    .get("path")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
                else {
                    continue;
                };
                let rewritten = json::rewrite_path(&raw, old_home, new_home);
                if !Path::new(&rewritten).is_file()
                    || !seen.insert(json::normalized_key(&rewritten))
                {
                    continue;
                }
                tab_object.insert("path".into(), json!(rewritten.clone()));
                kept.push(rewritten);
                tabs.push(tab);
            }
        }

        if let Some(active) = object.get("activePath").and_then(Value::as_str) {
            let rewritten = json::rewrite_path(active, old_home, new_home);
            let next = if kept
                .iter()
                .any(|path| json::normalized_key(path) == json::normalized_key(&rewritten))
            {
                json!(rewritten)
            } else {
                kept.first()
                    .cloned()
                    .map(Value::String)
                    .unwrap_or(Value::Null)
            };
            object.insert("activePath".into(), next);
        }
    }
    commit(
        plan,
        &path,
        before,
        value,
        "md-editor-session",
        "rewrote and filtered the restored editor tabs",
    );
}

// ---------------------------------------------------------------------------
// mise
// ---------------------------------------------------------------------------

fn rewrite_mise(plan: &mut RewritePlan, old_home: &str, new_home: &str) {
    let path = plan.paths.data_dir.join("mise").join("scan_dirs.json");
    let Some(mut value) = load(plan, &path) else {
        return;
    };
    let before = value.clone();
    {
        let Some(object) = value.as_object_mut() else {
            plan.notes.push(format!(
                "skipped {}: the document is not an object",
                path.display()
            ));
            return;
        };
        if let Some(Value::Array(directories)) = object.get_mut("directories") {
            let original = std::mem::take(directories);
            let mut seen = BTreeSet::new();
            for mut entry in original {
                let Some(entry_object) = entry.as_object_mut() else {
                    continue;
                };
                let Some(raw) = entry_object
                    .get("path")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
                else {
                    continue;
                };
                let rewritten = json::rewrite_path(&raw, old_home, new_home);
                if !Path::new(&rewritten).is_dir() || !seen.insert(json::normalized_key(&rewritten))
                {
                    continue;
                }
                entry_object.insert("path".into(), json!(rewritten));
                directories.push(entry);
            }
        }
    }
    commit(
        plan,
        &path,
        before,
        value,
        "mise-scan-dirs",
        "rewrote and filtered the mise scan directories",
    );
}

// ---------------------------------------------------------------------------
// moin
// ---------------------------------------------------------------------------

fn rewrite_moin_categories(plan: &mut RewritePlan, old_home: &str, new_home: &str) {
    let path = plan.paths.data_dir.join("moin").join("categories.json");
    let Some(mut value) = load(plan, &path) else {
        return;
    };
    let before = value.clone();
    {
        let Some(object) = value.as_object_mut() else {
            plan.notes.push(format!(
                "skipped {}: the document is not an object",
                path.display()
            ));
            return;
        };
        if let Some(Value::Array(categories)) = object.get_mut("categories") {
            for entry in categories.iter_mut() {
                let Some(category) = entry.as_object_mut() else {
                    continue;
                };
                for key in ["save_dir", "incomplete_dir"] {
                    let Some(raw) = category.get(key).and_then(Value::as_str).map(str::to_owned)
                    else {
                        continue;
                    };
                    let rewritten = json::rewrite_path(&raw, old_home, new_home);
                    let next = if Path::new(&rewritten).is_dir() {
                        json!(rewritten)
                    } else {
                        Value::Null
                    };
                    category.insert(key.into(), next);
                }
            }
        }
    }
    commit(
        plan,
        &path,
        before,
        value,
        "moin-categories",
        "rewrote the download category folders",
    );
}

fn rewrite_moin_settings(plan: &mut RewritePlan) {
    let path = plan.paths.data_dir.join("moin").join("settings.json");
    let Some(mut value) = load(plan, &path) else {
        return;
    };
    let before = value.clone();
    {
        let Some(object) = value.as_object_mut() else {
            plan.notes.push(format!(
                "skipped {}: the document is not an object",
                path.display()
            ));
            return;
        };
        object.insert("download_dir".into(), Value::Null);
        object.insert("aria2_path".into(), Value::Null);
        object.insert("rpc_token".into(), json!(""));
    }
    commit(
        plan,
        &path,
        before,
        value,
        "moin-settings",
        "cleared the download directory, aria2 path and RPC token",
    );
}

fn plan_moin_database(plan: &mut RewritePlan) {
    let path = plan.paths.data_dir.join("moin").join("downloads.db");
    if !path.is_file() {
        return;
    }
    plan.actions.push(super::RewriteAction {
        kind: "moin-db".to_string(),
        target: path.display().to_string(),
        detail: "rewrote the download destinations and task states".to_string(),
    });
    plan.moin_databases.push(path);
}

// ---------------------------------------------------------------------------
// argus
// ---------------------------------------------------------------------------

fn rewrite_argus(plan: &mut RewritePlan) {
    let path = plan.paths.data_dir.join("argus").join("settings.json");
    let Some(mut value) = load(plan, &path) else {
        return;
    };
    let before = value.clone();
    {
        let Some(object) = value.as_object_mut() else {
            plan.notes.push(format!(
                "skipped {}: the document is not an object",
                path.display()
            ));
            return;
        };
        object.insert("backgroundMonitoring".into(), json!(false));
    }
    commit(
        plan,
        &path,
        before,
        value,
        "argus-settings",
        "turned background monitoring off",
    );
}

// ---------------------------------------------------------------------------
// server/servers.json
// ---------------------------------------------------------------------------

fn rewrite_server_prefs(plan: &mut RewritePlan, machine: &MachinePaths) {
    let path = plan.paths.data_dir.join("server").join("servers.json");
    let Some(mut value) = load(plan, &path) else {
        return;
    };
    let before = value.clone();
    {
        let Some(object) = value.as_object_mut() else {
            plan.notes.push(format!(
                "skipped {}: the document is not an object",
                path.display()
            ));
            return;
        };
        if let Some(Value::Object(prefs)) = object.get_mut("prefs") {
            if let Some(Value::String(raw)) = prefs.get("localPanePath") {
                if !raw.trim().is_empty() {
                    let rewritten = machine.rewrite(raw);
                    let next = if Path::new(&rewritten).is_dir() {
                        Value::String(rewritten)
                    } else {
                        Value::Null
                    };
                    prefs.insert("localPanePath".into(), next);
                }
            }
        }
    }
    commit(
        plan,
        &path,
        before,
        value,
        "server-prefs",
        "rewrote the local SFTP pane folder",
    );
}

// ---------------------------------------------------------------------------
// frp/frp.json
// ---------------------------------------------------------------------------

fn rewrite_frp_runtimes(plan: &mut RewritePlan, machine: &MachinePaths) {
    let path = plan.paths.data_dir.join("frp").join("frp.json");
    let Some(mut value) = load(plan, &path) else {
        return;
    };
    let before = value.clone();
    {
        let Some(object) = value.as_object_mut() else {
            plan.notes.push(format!(
                "skipped {}: the document is not an object",
                path.display()
            ));
            return;
        };
        if let Some(Value::Array(runtimes)) = object.get_mut("runtimes") {
            for runtime in runtimes.iter_mut() {
                let Some(runtime) = runtime.as_object_mut() else {
                    continue;
                };
                if let Some(Value::String(raw)) = runtime.get("path") {
                    if !raw.trim().is_empty() {
                        let rewritten = machine.rewrite(raw);
                        runtime.insert("path".into(), Value::String(rewritten));
                    }
                }
            }
        }
    }
    commit(
        plan,
        &path,
        before,
        value,
        "frp-runtimes",
        "rewrote the FRP runtime paths",
    );
}

// ---------------------------------------------------------------------------
// .api-client: credential scrub fallback and local file paths
// ---------------------------------------------------------------------------

fn rewrite_api_workspace(plan: &mut RewritePlan, tier: BackupTier, machine: &MachinePaths) {
    let root = plan.paths.data_dir.join(".api-client");
    if !root.is_dir() {
        return;
    }
    let mut rewritten = 0usize;
    rewrite_api_directory(plan, &root, tier, machine, &mut rewritten);
    if rewritten > 0 {
        plan.notes.push(format!(
            "updated {rewritten} API workspace files after the restore"
        ));
    }
}

fn rewrite_api_directory(
    plan: &mut RewritePlan,
    dir: &Path,
    tier: BackupTier,
    machine: &MachinePaths,
    rewritten: &mut usize,
) {
    let Ok(entries) = fs::read_dir(dir) else {
        plan.notes.push(format!(
            "skipped {}: the directory cannot be read",
            dir.display()
        ));
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_dir() {
            rewrite_api_directory(plan, &path, tier, machine, rewritten);
            continue;
        }
        if !file_type.is_file()
            || !path
                .extension()
                .map(|extension| extension.eq_ignore_ascii_case("json"))
                .unwrap_or(false)
        {
            continue;
        }
        let Some(mut value) = load(plan, &path) else {
            continue;
        };
        let before = value.clone();
        let mut scrubbed = false;
        if tier != BackupTier::Full {
            let before_scrub = value.clone();
            crate::sanitize::scrub_api_value(&mut value);
            scrubbed = value != before_scrub;
        }
        let paths_changed = rewrite_api_file_paths(&mut value, machine);
        if value != before {
            *rewritten += 1;
            let detail = match (scrubbed, paths_changed) {
                (true, true) => "cleared the saved API credentials and rewrote local file paths",
                (true, false) => "cleared the saved API credentials",
                (false, true) => "rewrote the local API file paths",
                (false, false) => "updated the API workspace document",
            };
            record(plan, "api-client", &path, detail, value);
        }
    }
}

/// Rewrite every `body.filePaths` entry in an API client document; a value
/// whose rewritten path is not a file is removed.
fn rewrite_api_file_paths(value: &mut Value, machine: &MachinePaths) -> bool {
    let mut changed = false;
    match value {
        Value::Object(map) => {
            if let Some(Value::Object(body)) = map.get_mut("body") {
                if let Some(Value::Object(file_paths)) = body.get_mut("filePaths") {
                    let original = std::mem::take(file_paths);
                    for (key, entry) in original {
                        match entry {
                            Value::String(raw) => {
                                let rewritten = machine.rewrite(&raw);
                                if Path::new(&rewritten).is_file() {
                                    if rewritten != raw {
                                        changed = true;
                                    }
                                    file_paths.insert(key, Value::String(rewritten));
                                } else {
                                    changed = true;
                                }
                            }
                            other => {
                                file_paths.insert(key, other);
                            }
                        }
                    }
                }
            }
            for child in map.values_mut() {
                if rewrite_api_file_paths(child, machine) {
                    changed = true;
                }
            }
        }
        Value::Array(items) => {
            for child in items {
                if rewrite_api_file_paths(child, machine) {
                    changed = true;
                }
            }
        }
        _ => {}
    }
    changed
}

// ---------------------------------------------------------------------------
// agent-sync/
// ---------------------------------------------------------------------------

fn rewrite_agent_sync(plan: &mut RewritePlan, machine: &MachinePaths) {
    let dir = plan.paths.data_dir.join("agent-sync");
    if !dir.is_dir() {
        return;
    }
    rewrite_agent_sync_global(plan, &dir, machine);
    rewrite_agent_sync_projects(plan, &dir, machine);
    rewrite_agent_sync_git(plan, &dir, machine);
}

fn rewrite_string_field(
    object: &mut Map<String, Value>,
    key: &str,
    machine: &MachinePaths,
) -> bool {
    let Some(Value::String(raw)) = object.get(key) else {
        return false;
    };
    if raw.is_empty() {
        return false;
    }
    let rewritten = machine.rewrite(raw);
    if rewritten == *raw {
        return false;
    }
    object.insert(key.into(), Value::String(rewritten));
    true
}

fn rewrite_root_field(object: &mut Map<String, Value>, key: &str, machine: &MachinePaths) -> bool {
    let Some(Value::String(raw)) = object.get(key) else {
        return false;
    };
    let rewritten = machine.rewrite(raw);
    let next = if !rewritten.trim().is_empty() && !Path::new(&rewritten).is_dir() {
        String::new()
    } else {
        rewritten
    };
    if next == *raw {
        return false;
    }
    object.insert(key.into(), Value::String(next));
    true
}

fn rewrite_agent_sync_global(plan: &mut RewritePlan, dir: &Path, machine: &MachinePaths) {
    let path = dir.join("global.local.json");
    let Some(mut value) = load(plan, &path) else {
        return;
    };
    let before = value.clone();
    {
        let Some(object) = value.as_object_mut() else {
            plan.notes.push(format!(
                "skipped {}: the document is not an object",
                path.display()
            ));
            return;
        };
        rewrite_string_field(object, "repoPath", machine);
        rewrite_string_field(object, "remote", machine);
        if let Some(Value::Array(projects)) = object.get_mut("projects") {
            for project in projects.iter_mut() {
                if let Some(project) = project.as_object_mut() {
                    rewrite_root_field(project, "root", machine);
                    rewrite_string_field(project, "worktreePath", machine);
                }
            }
        }
        if let Some(Value::Array(source_map)) = object.get_mut("sourceMap") {
            for entry in source_map.iter_mut() {
                let Some(entry) = entry.as_object_mut() else {
                    continue;
                };
                if let Some(Value::Array(sources)) = entry.get_mut("sources") {
                    for source in sources.iter_mut() {
                        if let Some(source) = source.as_object_mut() {
                            rewrite_string_field(source, "root", machine);
                        }
                    }
                }
            }
        }
        if let Some(Value::Array(install_map)) = object.get_mut("installMap") {
            for entry in install_map.iter_mut() {
                let Some(entry) = entry.as_object_mut() else {
                    continue;
                };
                if let Some(Value::Array(targets)) = entry.get_mut("targets") {
                    for target in targets.iter_mut() {
                        if let Some(target) = target.as_object_mut() {
                            rewrite_string_field(target, "path", machine);
                        }
                    }
                }
            }
        }
        if let Some(Value::Array(trust)) = object.get_mut("trust") {
            for entry in trust.iter_mut() {
                if let Some(entry) = entry.as_object_mut() {
                    rewrite_string_field(entry, "remote", machine);
                }
            }
        }
    }
    commit(
        plan,
        &path,
        before,
        value,
        "agent-sync",
        "rewrote the agent-sync local paths",
    );
}

fn rewrite_agent_sync_projects(plan: &mut RewritePlan, dir: &Path, machine: &MachinePaths) {
    let projects_dir = dir.join("projects");
    let Ok(entries) = fs::read_dir(&projects_dir) else {
        return;
    };
    let mut files: Vec<PathBuf> = entries
        .flatten()
        .filter(|entry| {
            entry
                .file_type()
                .map(|kind| kind.is_file())
                .unwrap_or(false)
                && entry.file_name().to_string_lossy().ends_with(".local.json")
        })
        .map(|entry| entry.path())
        .collect();
    files.sort();
    for path in files {
        let Some(mut value) = load(plan, &path) else {
            continue;
        };
        let before = value.clone();
        {
            let Some(object) = value.as_object_mut() else {
                plan.notes.push(format!(
                    "skipped {}: the document is not an object",
                    path.display()
                ));
                continue;
            };
            rewrite_root_field(object, "projectRoot", machine);
            rewrite_string_field(object, "worktreePath", machine);
            rewrite_string_field(object, "remote", machine);
            if let Some(Value::Array(source_map)) = object.get_mut("sourceMap") {
                for entry in source_map.iter_mut() {
                    let Some(entry) = entry.as_object_mut() else {
                        continue;
                    };
                    if let Some(Value::Array(sources)) = entry.get_mut("sources") {
                        for source in sources.iter_mut() {
                            if let Some(source) = source.as_object_mut() {
                                rewrite_string_field(source, "path", machine);
                            }
                        }
                    }
                }
            }
        }
        commit(
            plan,
            &path,
            before,
            value,
            "agent-sync",
            "rewrote the project agent-sync local paths",
        );
    }
}

fn rewrite_agent_sync_git(plan: &mut RewritePlan, dir: &Path, machine: &MachinePaths) {
    let repo_git = dir.join("repo").join(".git");
    let worktrees = repo_git.join("worktrees");
    if let Ok(entries) = fs::read_dir(&worktrees) {
        let mut directories: Vec<PathBuf> = entries
            .flatten()
            .filter(|entry| entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false))
            .map(|entry| entry.path())
            .collect();
        directories.sort();
        for worktree in directories {
            let gitdir = worktree.join("gitdir");
            if gitdir.is_file() {
                rewrite_agent_sync_gitdir(plan, &gitdir, machine);
            }
        }
    }

    if let Ok(entries) = fs::read_dir(dir) {
        let mut stores: Vec<PathBuf> = entries
            .flatten()
            .filter(|entry| {
                entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false)
                    && entry.file_name().to_string_lossy().starts_with("repo-")
            })
            .map(|entry| entry.path())
            .collect();
        stores.sort();
        for store in stores {
            let pointer = store.join(".git");
            if pointer.is_file() {
                rewrite_agent_sync_worktree_file(plan, &pointer, machine);
            }
        }
    }

    let config = repo_git.join("config");
    if config.is_file() {
        rewrite_agent_sync_git_config(plan, &config, machine);
    }
}

fn split_line_ending(text: &str) -> (&str, &str) {
    let end = text.trim_end_matches(['\r', '\n']).len();
    (&text[..end], &text[end..])
}

fn rewrite_agent_sync_gitdir(plan: &mut RewritePlan, path: &Path, machine: &MachinePaths) {
    let text = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) => {
            plan.notes.push(format!(
                "skipped {}: the file cannot be read ({error})",
                path.display()
            ));
            return;
        }
    };
    let (body, ending) = split_line_ending(&text);
    let line = body.trim();
    let rewritten = machine.rewrite_slashes(line);
    if rewritten == line {
        return;
    }
    let new_text = format!("{rewritten}{ending}");
    record_raw(
        plan,
        "agent-sync-git",
        path,
        "rewrote the agent-sync worktree pointer",
        new_text.into_bytes(),
    );
}

fn rewrite_agent_sync_worktree_file(plan: &mut RewritePlan, path: &Path, machine: &MachinePaths) {
    let text = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) => {
            plan.notes.push(format!(
                "skipped {}: the file cannot be read ({error})",
                path.display()
            ));
            return;
        }
    };
    let (body, ending) = split_line_ending(&text);
    let Some(rest) = body.strip_prefix("gitdir:") else {
        plan.notes.push(format!(
            "skipped {}: unrecognized git worktree pointer",
            path.display()
        ));
        return;
    };
    let whitespace_len = rest.len() - rest.trim_start().len();
    let whitespace = &rest[..whitespace_len];
    let raw_path = rest[whitespace_len..].trim_end();
    let rewritten = machine.rewrite_slashes(raw_path);
    let new_body = format!("gitdir:{whitespace}{rewritten}");
    if new_body == body {
        return;
    }
    let new_text = format!("{new_body}{ending}");
    record_raw(
        plan,
        "agent-sync-git",
        path,
        "rewrote the agent-sync worktree pointer",
        new_text.into_bytes(),
    );
}

fn rewrite_agent_sync_git_config(plan: &mut RewritePlan, path: &Path, machine: &MachinePaths) {
    let text = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) => {
            plan.notes.push(format!(
                "skipped {}: the file cannot be read ({error})",
                path.display()
            ));
            return;
        }
    };
    let mut output = String::with_capacity(text.len());
    let mut changed = false;
    for line in text.split_inclusive('\n') {
        let (content, ending) = if let Some(stripped) = line.strip_suffix("\r\n") {
            (stripped, "\r\n")
        } else if let Some(stripped) = line.strip_suffix('\n') {
            (stripped, "\n")
        } else {
            (line, "")
        };
        match rewrite_git_config_line(content, machine) {
            Some(rewritten) => {
                output.push_str(&rewritten);
                output.push_str(ending);
                changed = true;
            }
            None => output.push_str(line),
        }
    }
    if changed {
        record_raw(
            plan,
            "agent-sync-git",
            path,
            "rewrote the local repository URLs in the agent-sync git config",
            output.into_bytes(),
        );
    }
}

fn rewrite_git_config_line(line: &str, machine: &MachinePaths) -> Option<String> {
    let indented = line.trim_start();
    let indent_len = line.len() - indented.len();
    let equals = indented.find('=')?;
    let key = indented[..equals].trim();
    if !(key.eq_ignore_ascii_case("url") || key.eq_ignore_ascii_case("pushurl")) {
        return None;
    }
    let after = &indented[equals + 1..];
    let leading_len = after.len() - after.trim_start().len();
    let leading = &after[..leading_len];
    let value_with_trailing = after.trim_start();
    let value_len = value_with_trailing.trim_end().len();
    let value = &value_with_trailing[..value_len];
    let trailing = &value_with_trailing[value_len..];
    if value.is_empty() {
        return None;
    }
    let (prefix_quote, inner, suffix_quote) =
        if value.len() >= 2 && value.starts_with('"') && value.ends_with('"') {
            ("\"", &value[1..value.len() - 1], "\"")
        } else {
            ("", value, "")
        };
    let rewritten_inner = machine.rewrite_slashes(inner);
    if rewritten_inner == inner {
        return None;
    }
    let indent = &line[..indent_len];
    let key_part = &indented[..equals];
    let new_value = format!("{prefix_quote}{rewritten_inner}{suffix_quote}");
    Some(format!("{indent}{key_part}={leading}{new_value}{trailing}"))
}
