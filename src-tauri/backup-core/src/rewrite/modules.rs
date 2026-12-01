//! The per-item rewrite rules applied after a restore.
//!
//! Every function reads one restored document, changes only the fields that
//! point at the old machine, and records the result on the plan. Existence
//! checks use the rewritten path, so a project that did not come along is
//! dropped instead of being pointed at a guess.

use std::collections::BTreeSet;
use std::fs;
use std::path::Path;

use serde_json::{json, Map, Value};

use super::json::{self, Loaded};
use super::{item_applied, record, RewritePlan};
use crate::models::BackupTier;

/// Build the JSON rewrite plan for every applied item that carries a path.
pub(crate) fn plan(plan: &mut RewritePlan) {
    let old_home = plan.manifest.source.home.clone();
    let new_home = plan.paths.home.to_string_lossy().into_owned();
    let tier = plan.manifest.tier;

    if item_applied(plan, "core.config") {
        rewrite_config(plan, tier);
    }
    if item_applied(plan, "core.projects") {
        rewrite_projects(plan, &old_home, &new_home);
    }
    if item_applied(plan, "workspace.db") {
        rewrite_db_folders(plan, &old_home, &new_home);
    }
    if item_applied(plan, "workspace.git") {
        rewrite_git(plan, &old_home, &new_home);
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
    if item_applied(plan, "platform.argus") {
        rewrite_argus(plan);
    }
    if item_applied(plan, "workspace.api") && tier != BackupTier::Full {
        scrub_api_workspace(plan);
    }

    if item_applied(plan, "platform.clash") || item_applied(plan, "platform.clashProfiles") {
        plan.notes
            .push("the restored Clash controller port may already be in use".to_string());
    }
    if item_applied(plan, "core.ports") {
        plan.notes
            .push("the restored pinned ports may already be in use".to_string());
    }
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

/// Read a target document, recording a note when it exists but does not parse.
pub(super) fn load(plan: &mut RewritePlan, path: &Path) -> Option<Value> {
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
        plan.notes
            .push(format!("removed {dropped} recent projects that no longer exist"));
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

fn rewrite_db_folders(plan: &mut RewritePlan, old_home: &str, new_home: &str) {
    let Some(old_projects) = plan.old_projects.clone() else {
        plan.notes.push(
            "project workspace folders were not recomputed: the archive has no project list"
                .to_string(),
        );
        return;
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
    }
}

// ---------------------------------------------------------------------------
// .git-repo
// ---------------------------------------------------------------------------

fn rewrite_git(plan: &mut RewritePlan, old_home: &str, new_home: &str) {
    let dir = plan.paths.data_dir.join(".git-repo");
    rewrite_git_settings(plan, &dir, old_home, new_home);
    rewrite_git_tabs(plan, &dir, old_home, new_home);
    rewrite_git_shortcuts(plan, &dir, old_home, new_home);
    rewrite_git_prefs(plan, &dir, old_home, new_home);
    rewrite_git_identity(plan, &dir, old_home, new_home);
    rewrite_git_drafts(plan, &dir, old_home, new_home);
    rewrite_recent_repositories(plan, &dir, old_home, new_home);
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
                if Path::new(&rewritten).is_dir()
                    && seen.insert(json::normalized_key(&rewritten))
                {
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
        if !Path::new(&rewritten).is_dir()
            || !seen.insert(json::normalized_key(&rewritten))
        {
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
        if !Path::new(&rewritten).is_dir()
            || !seen.insert(json::normalized_key(&rewritten))
        {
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
                kept.first().cloned().map(Value::String).unwrap_or(Value::Null)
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
                if !Path::new(&rewritten).is_dir()
                    || !seen.insert(json::normalized_key(&rewritten))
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
                    let Some(raw) = category
                        .get(key)
                        .and_then(Value::as_str)
                        .map(str::to_owned)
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
// .api-client (defensive auth reset)
// ---------------------------------------------------------------------------

/// The JSON keys an API client's `auth` object may hold a credential in.
const API_AUTH_SECRET_KEYS: [&str; 5] = [
    "token",
    "username",
    "password",
    "apiKeyName",
    "apiKeyValue",
];

fn scrub_api_workspace(plan: &mut RewritePlan) {
    let root = plan.paths.data_dir.join(".api-client");
    if !root.is_dir() {
        return;
    }
    let mut rewritten = 0usize;
    scrub_api_directory(plan, &root, &mut rewritten);
    if rewritten > 0 {
        plan.notes.push(format!(
            "cleared API authentication from {rewritten} workspace files"
        ));
    }
}

fn scrub_api_directory(plan: &mut RewritePlan, dir: &Path, rewritten: &mut usize) {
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
            scrub_api_directory(plan, &path, rewritten);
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
        scrub_api_auth(&mut value);
        if value != before {
            *rewritten += 1;
            record(
                plan,
                "api-client",
                &path,
                "cleared the saved API authentication",
                value,
            );
        }
    }
}

fn scrub_api_auth(value: &mut Value) {
    match value {
        Value::Object(map) => {
            if let Some(Value::Object(auth)) = map.get_mut("auth") {
                if auth.contains_key("kind") {
                    auth.insert("kind".into(), json!("none"));
                    for key in API_AUTH_SECRET_KEYS {
                        if auth.contains_key(key) {
                            auth.insert(key.into(), json!(""));
                        }
                    }
                }
            }
            for child in map.values_mut() {
                scrub_api_auth(child);
            }
        }
        Value::Array(items) => {
            for child in items {
                scrub_api_auth(child);
            }
        }
        _ => {}
    }
}
