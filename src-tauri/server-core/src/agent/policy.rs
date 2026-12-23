use crate::{AgentPolicy, AgentTerminalPrefs, ServerError, ServerResult};

#[derive(Debug, PartialEq)]
pub(crate) enum Verdict {
    Allow,
    NeedsApproval,
}

pub(super) fn pattern(index: usize, entry: &str) -> ServerResult<regex::Regex> {
    regex::Regex::new(entry).map_err(|_| {
        ServerError::invalid_input("Invalid blacklist expression.")
            .with_detail(serde_json::json!({"index":index,"entry":entry}))
    })
}

pub(crate) fn evaluate(
    policy: AgentPolicy,
    prefs: &AgentTerminalPrefs,
    command: &str,
) -> ServerResult<Verdict> {
    if command.trim().is_empty() || command.contains('\0') {
        return Err(ServerError::invalid_input("Invalid terminal command."));
    }
    if policy == AgentPolicy::Full {
        return Ok(Verdict::Allow);
    }
    for (index, entry) in prefs.blacklist.iter().enumerate() {
        if pattern(index, entry)?.is_match(command) {
            return Err(ServerError::policy_denied("blacklist"));
        }
    }
    if policy == AgentPolicy::Approval {
        return Ok(Verdict::NeedsApproval);
    }
    let unsafe_syntax = || ServerError::policy_denied("unsafe-syntax");
    // Reject line-editor controls, expansion and quoting rather than attempting
    // to emulate the remote shell. Configured prefixes can only narrow this set.
    if command.len() > 2048
        || !command
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b" -./_|&;".contains(&c))
    {
        return Err(unsafe_syntax());
    }
    let normalized = command.replace("&&", ";").replace("||", ";");
    let mut pipe = false;
    for part in normalized.split_inclusive([';', '|']) {
        let segment = part.trim_end_matches([';', '|']).trim();
        if segment.is_empty() || segment.contains('&') {
            return Err(unsafe_syntax());
        }
        if !prefs
            .whitelist
            .iter()
            .any(|w| segment == w || segment.strip_prefix(w).is_some_and(|s| s.starts_with(' ')))
        {
            return Err(ServerError::policy_denied("not-whitelisted"));
        }
        let args = segment.split_ascii_whitespace().collect::<Vec<_>>();
        let safe = match args.as_slice() {
            ["pwd" | "whoami" | "id" | "uptime" | "hostname" | "date" | "free" | "uname" | "df"
            | "ls"] => true,
            ["uname", "-a" | "-r" | "-s" | "-m"] | ["df", "-h" | "-H"] | ["free", "-h" | "-m"] => {
                true
            }
            ["ls", options] => options
                .strip_prefix('-')
                .is_some_and(|s| !s.is_empty() && s.bytes().all(|c| b"laAh1".contains(&c))),
            ["wc" | "head" | "tail" | "cat" | "sort" | "uniq"] | ["wc", "-l" | "-c" | "-w"] => pipe,
            ["grep", word] => pipe && word.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_'),
            _ => false,
        };
        if !safe {
            return Err(unsafe_syntax());
        }
        pipe = part.ends_with('|');
    }
    if normalized.trim_end().ends_with([';', '|']) {
        return Err(unsafe_syntax());
    }
    Ok(Verdict::Allow)
}
