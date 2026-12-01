//! Machine-bound credential flags that cannot survive a restore.
//!
//! The vault file carries the real secrets, so a restore without it leaves
//! `servers.json` and `frp.json` claiming credentials that are not there. Those
//! flags are cleared. A restore that did carry the vault keeps them; the vault
//! entries were restored with it. Git account verification tokens live in the
//! OS keychain rather than the vault, so they are reset on every restore of the
//! Git workspace.

use serde_json::Value;

use super::modules::load;
use super::{item_applied, record, RewritePlan};

/// Add the flag cleanup the restored items need.
pub(crate) fn plan(plan: &mut RewritePlan) {
    let vault_restored = plan.applied.contains("vault.file")
        && plan.manifest.items.iter().any(|item| item.id == "vault.file");
    if !vault_restored {
        if item_applied(plan, "conn.servers") {
            clear_server_flags(plan);
        }
        if item_applied(plan, "conn.frp") {
            clear_frp_flags(plan);
        }
    }
    if item_applied(plan, "workspace.git") {
        reset_git_accounts(plan);
    }
}

/// `server/servers.json`: no password, private key or passphrase is present.
fn clear_server_flags(plan: &mut RewritePlan) {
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
        if let Some(Value::Array(profiles)) = object.get_mut("profiles") {
            for profile in profiles.iter_mut() {
                let Some(profile) = profile.as_object_mut() else {
                    continue;
                };
                for key in ["hasPassword", "hasPrivateKey", "hasPassphrase"] {
                    profile.insert(key.into(), Value::Bool(false));
                }
            }
        }
    }
    if value != before {
        record(
            plan,
            "server-flags",
            &path,
            "cleared the server credential flags because the vault was not restored",
            value,
        );
    }
}

/// `frp/frp.json`: no auth token and no runtime path survives.
fn clear_frp_flags(plan: &mut RewritePlan) {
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
        if let Some(Value::Array(profiles)) = object.get_mut("profiles") {
            for profile in profiles.iter_mut() {
                if let Some(profile) = profile.as_object_mut() {
                    profile.insert("hasToken".into(), Value::Bool(false));
                }
            }
        }
        if let Some(Value::Array(runtimes)) = object.get_mut("runtimes") {
            for runtime in runtimes.iter_mut() {
                if let Some(runtime) = runtime.as_object_mut() {
                    runtime.insert("path".into(), Value::String(String::new()));
                }
            }
        }
    }
    if value != before {
        record(
            plan,
            "frp-flags",
            &path,
            "cleared the FRP token flags and runtime paths because the vault was not restored",
            value,
        );
    }
}

/// `.git-repo/accounts.json`: every saved account has to be authorized again.
fn reset_git_accounts(plan: &mut RewritePlan) {
    let path = plan
        .paths
        .data_dir
        .join(".git-repo")
        .join("accounts.json");
    let Some(mut value) = load(plan, &path) else {
        return;
    };
    let before = value.clone();
    {
        let Some(items) = value.as_array_mut() else {
            plan.notes.push(format!(
                "skipped {}: the document is not a list",
                path.display()
            ));
            return;
        };
        for entry in items.iter_mut() {
            let Some(account) = entry.as_object_mut() else {
                continue;
            };
            account.insert("verified".into(), Value::Bool(false));
            account.insert("verifiedAt".into(), Value::Null);
        }
    }
    if value != before {
        record(
            plan,
            "git-accounts",
            &path,
            "reset the saved Git account verifications",
            value,
        );
    }
}
