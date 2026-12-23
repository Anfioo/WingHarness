use super::policy;
use crate::{store, AgentPolicy, AgentTerminalPrefs, ServerError, ServerResult};
use std::{fs, path::Path, sync::Mutex};

const DEFAULT_ALLOW: &[&str] = &[
    "ls",
    "pwd",
    "cat",
    "head",
    "tail",
    "less",
    "grep",
    "rg",
    "stat",
    "file",
    "wc",
    "sort",
    "uniq",
    "cut",
    "df",
    "du",
    "free",
    "uptime",
    "uname",
    "whoami",
    "id",
    "hostname",
    "date",
    "ps",
    "top",
    "systemctl status",
    "journalctl",
    "docker ps",
    "docker images",
    "git status",
    "git log",
    "git diff",
];
const DEFAULT_DENY: &[&str] = &[
    "rm\\s+-rf\\s+/",
    "rm\\s+-rf\\s+\\*",
    "\\bmkfs(\\.|\\s|$)",
    "\\bdd\\b.*\\bof=/dev/",
    "\\bshutdown\\b",
    "\\breboot\\b",
    "\\bpoweroff\\b",
    "\\bhalt\\b",
    ":\\s*\\(\\s*\\)\\s*\\{",
    "curl[^|]*\\|\\s*(sh|bash)",
    "wget[^|]*\\|\\s*(sh|bash)",
    "chmod\\s+-R\\s+777\\s+/",
    ">\\s*/dev/sd",
];
static LOCK: Mutex<()> = Mutex::new(());

pub(super) fn defaults() -> AgentTerminalPrefs {
    AgentTerminalPrefs {
        default_policy: AgentPolicy::Approval,
        profile_policies: None,
        whitelist: DEFAULT_ALLOW.iter().map(|v| v.to_string()).collect(),
        blacklist: DEFAULT_DENY.iter().map(|v| v.to_string()).collect(),
    }
}

fn normalize(mut prefs: AgentTerminalPrefs) -> ServerResult<AgentTerminalPrefs> {
    for (blacklist, list) in [(false, &mut prefs.whitelist), (true, &mut prefs.blacklist)] {
        // Report the original, zero-based index even after removing duplicates.
        for (index, raw) in std::mem::take(list).into_iter().enumerate() {
            let entry = raw.trim();
            if entry.is_empty() || list.iter().any(|e| e == entry) {
                continue;
            }
            if entry.chars().count() > 200 || list.len() >= 200 {
                return Err(ServerError::invalid_input("Terminal rule limit exceeded."));
            }
            if blacklist {
                policy::pattern(index, entry)?;
            }
            list.push(entry.to_owned());
        }
    }
    Ok(prefs)
}
fn io_error() -> ServerError {
    ServerError::internal("Terminal preferences are unavailable.")
}
fn load(path: &Path) -> ServerResult<AgentTerminalPrefs> {
    let bytes = match fs::read(path) {
        Ok(v) => v,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(defaults()),
        Err(_) => Vec::new(),
    };
    let parse = || {
        let mut json = serde_json::from_slice::<serde_json::Value>(&bytes).ok()?;
        let obj = json.as_object_mut()?;
        if obj.get("version").is_some_and(|v| v != 1) {
            return None;
        }
        let defaults = defaults();
        if !matches!(
            obj.get("defaultPolicy").and_then(|v| v.as_str()),
            Some("full" | "readonly" | "approval")
        ) {
            obj.insert("defaultPolicy".into(), serde_json::json!("approval"));
        }
        obj.entry("whitelist")
            .or_insert_with(|| serde_json::json!(defaults.whitelist));
        obj.entry("blacklist")
            .or_insert_with(|| serde_json::json!(defaults.blacklist));
        normalize(serde_json::from_value(json).ok()?).ok()
    };
    if let Some(prefs) = parse() {
        return Ok(prefs);
    }
    let mut backup = path.with_extension(format!("json.bak-{}", store::unix_now()));
    if backup.exists() {
        backup = path.with_extension(format!(
            "json.bak-{}-{}",
            store::unix_now(),
            uuid::Uuid::new_v4()
        ));
    }
    fs::rename(path, backup).map_err(|_| io_error())?;
    Ok(defaults())
}

pub(super) fn access(
    path: &Path,
    update: Option<AgentTerminalPrefs>,
) -> ServerResult<AgentTerminalPrefs> {
    let _lock = LOCK.lock().map_err(|_| io_error())?;
    let Some(update) = update else {
        return load(path);
    };
    let mut prefs = normalize(update)?;
    let old = load(path)?;
    if prefs.profile_policies.is_none() {
        prefs.profile_policies = old.profile_policies;
    }
    let mut value = serde_json::to_value(&prefs).map_err(|_| io_error())?;
    value["version"] = 1.into();
    store::write_json_atomic(path, &value).map_err(|_| io_error())?;
    Ok(prefs)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn isolated_store() {
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let path = dir.join("agent.json");
        let mut p = access(&path, None).unwrap();
        assert_eq!(p.default_policy, AgentPolicy::Approval);
        p.profile_policies = Some([("one".into(), AgentPolicy::Readonly)].into());
        p.whitelist = vec![" ls ".into(), "".into(), "ls".into()];
        access(&path, Some(p)).unwrap();
        let p = access(&path, None).unwrap();
        assert_eq!(p.whitelist, ["ls"]);
        let mut legacy = access(&path, Some(defaults())).unwrap();
        assert_eq!(legacy.profile_policies, p.profile_policies);
        legacy.profile_policies = Some(Default::default());
        access(&path, Some(legacy)).unwrap();
        assert!(access(&path, None)
            .unwrap()
            .profile_policies
            .unwrap()
            .is_empty());
        let mut bad = defaults();
        bad.blacklist = vec![" ".into(), "[".into()];
        let error = access(&path, Some(bad)).unwrap_err();
        assert_eq!(error.code, crate::ServerErrorCode::InvalidInput);
        assert_eq!(error.detail.unwrap()["index"], 1);
        assert!(!path.with_extension("json.tmp").exists());
        fs::write(&path, "{").unwrap();
        assert_eq!(
            access(&path, None).unwrap().default_policy,
            AgentPolicy::Approval
        );
        assert!(fs::read_dir(&dir).unwrap().any(|e| e
            .unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with("agent.json.bak-")));
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn defaults_fallback_and_rule_limits() {
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let path = dir.join("agent.json");
        let defaults = access(&path, None).unwrap();
        assert_eq!(defaults.default_policy, AgentPolicy::Approval);
        assert!(defaults.whitelist.iter().any(|e| e == "ls"));
        assert!(defaults.blacklist.iter().any(|e| e == "\\bshutdown\\b"));
        assert!(defaults.profile_policies.is_none());

        fs::create_dir_all(&dir).unwrap();
        fs::write(&path, r#"{"version":1,"defaultPolicy":"bogus"}"#).unwrap();
        let loaded = access(&path, None).unwrap();
        assert_eq!(loaded.default_policy, AgentPolicy::Approval);
        assert_eq!(loaded.whitelist, defaults.whitelist);
        assert_eq!(loaded.blacklist, defaults.blacklist);

        let mut long = defaults.clone();
        long.whitelist = vec!["a".repeat(201)];
        assert_eq!(
            access(&path, Some(long)).unwrap_err().code,
            crate::ServerErrorCode::InvalidInput
        );
        let mut many = defaults.clone();
        many.whitelist = (0..201).map(|i| format!("c{i}")).collect();
        assert_eq!(
            access(&path, Some(many)).unwrap_err().code,
            crate::ServerErrorCode::InvalidInput
        );
        let mut scoped = defaults.clone();
        scoped.profile_policies = Some([("p".to_owned(), AgentPolicy::Full)].into());
        access(&path, Some(scoped)).unwrap();
        assert_eq!(
            access(&path, None).unwrap().profile_policies.unwrap()["p"],
            AgentPolicy::Full
        );
        fs::remove_dir_all(dir).unwrap();
    }
}
