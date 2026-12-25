# MCP Servers

The MCP Hub ships one **built-in server** named `servers`. It is not a child
process: it runs in-process and exposes the server manager's SSH profiles,
connection state, SFTP reads and transfers, and AI-controlled terminal sessions
to MCP clients connected to the hub's SSE endpoint.

The security model (allowlist, blocklist, read-only and approval ideas) was
written for this repository; no upstream code was copied, so
`THIRD_PARTY_NOTICES.md` and `docs/UPSTREAM_PROJECTS.md` are unchanged.

## Where it runs

- It is part of [MCP Hub](./MCP_HUB.md) on `127.0.0.1:24680/sse`. The MCP Hub
  must be started from the MCP Hub page first.
- The provider is always present; it is **not** stored in `config.json` and
  never starts a child. In **Servers** it appears as a read-only row with a
  `Built-in` badge, 17 tools, and disabled edit/delete/enable controls.
- A config entry named `servers` is ignored on load, and
  `mcphub_add_server`, `mcphub_update_server`, `mcphub_remove_server` and
  `mcphub_set_server_enabled` reject the reserved name.
- Tools are listed in **Tools** with their per-tool switches. `mcphub_list_tools`
  and `mcphub_regenerate_cache` merge the built-in definitions with the external
  servers.

## Authentication and token scope

Authentication happens on the HTTP layer for every request to `/sse` and
`/message`: once any token exists, missing or invalid credentials get `401`.
The built-in `servers` capability is narrower than that HTTP check:

- The SSE connection must have been opened with a valid token whose scope
  **grants the built-in server**, and every `POST /message` on that session
  must carry a valid token with the **same token fingerprint** and the same
  built-in scope. Opening with an unscoped or wrong token, or rotating to a
  different token for POSTs, drops the built-in capability for that session.
- `allowed_servers` is evaluated for `servers` as follows:

  | Stored scope | Built-in `servers` capability |
  | --- | --- |
  | unset (`null` / omitted — the UI default when no server is selected) | granted (unrestricted) |
  | explicit list containing `"servers"` | granted |
  | explicit list without `"servers"` | denied |
  | explicit empty list `[]` | **denied** |

  The Tokens table shows an unset scope as "All servers" and an explicit empty
  list as `[]`; creating a token without selecting servers sends no scope
  (unrestricted), while a hand-written `[]` authorizes no built-in server.
- The legacy `auth-token` single token has no scope and therefore grants the
  built-in server while it is the valid credential.
- **No token at all:** a fresh install with no tokens is open at the HTTP level
  for external servers, but there is no authenticated principal, so the built-in
  `servers` provider is **not** reachable. Create a token (with the built-in
  scope, or no scope) and connect with it.

This binding exists **only** for the built-in capability. External (stdio)
servers keep per-request authentication: an SSE session opened with token A may
call external tools with a currently valid token B, so token rotation does not
break external tools. A request routed as external never inherits the built-in
client, and an invalid or missing token is still rejected with `401`. If the
built-in scope is absent on either side, calls to `servers` are refused with
`forbidden: Authorized SSE session required`.

Display names are never authorization. `initialize.clientInfo.name` (used as
the default terminal agent label) and the name shown in the Tokens table do not
grant access; only the token scope and fingerprint do.

In tool listings and discovery, the built-in tools only appear for a session
that holds the built-in capability. Without it, `tools/list`, `discover` and
`execute` see external servers only.

## Built-in tools

All tools return an MCP text result whose text is JSON:

```json
{ "content": [{ "type": "text", "text": "<JSON>" }], "isError": false }
```

Failures are JSON-RPC errors (`-32000`) with `<error-code>: <message>` and,
when present, ` | detail: <JSON>`. Read tools set `readOnlyHint: true`; write
and terminal tools set `readOnlyHint: false` and `destructiveHint: true`.

| Tool | Access | Default enabled | Parameters | Backing command |
| --- | --- | --- | --- | --- |
| `profiles_list` | read | yes | `{}` | `server_profiles_list` |
| `connection_state` | read | yes | `profile_id` | `server_connection_state` |
| `sftp_home` | read | yes | `profile_id` | `server_sftp_home` |
| `sftp_list` | read | yes | `profile_id`, `path` | `server_sftp_list` |
| `sftp_stat` | read | yes | `profile_id`, `path` | `server_sftp_stat` |
| `sftp_read_text` | read | yes | `profile_id`, `path` | `server_sftp_read_text` ({path, content, modifiedAt, size}) |
| `transfer_list` | read | yes | `{}` | `server_transfer_list` |
| `shell_list` | read | yes | `{}` | `server_agent_shell_list` |
| `sftp_mkdir` | write | **no** | `profile_id`, `path` | `server_agent` change (diff approval) |
| `sftp_rename` | write | **no** | `profile_id`, `from`, `to` | `server_agent` change (diff approval) |
| `sftp_delete` | write | **no** | `profile_id`, `path`, `is_dir` | `server_agent` change (diff approval) |
| `sftp_write_text` | write | **no** | `profile_id`, `path`, `content` | `server_agent` change (full-file diff) |
| `sftp_edit_text` | write | **no** | `profile_id`, `path`, `old_text`, `new_text`, `replace_all?` | `server_agent` change (exact-replace diff) |
| `shell_open` | terminal | yes | `profile_id`, `name`, `agent?` | `server_agent_shell_open` |
| `shell_run` | terminal | yes | `session_id`, `command`, `timeout_ms?` | `server_agent_shell_run` |
| `shell_interrupt` | terminal | yes | `session_id` | `server_agent_shell_interrupt` |
| `shell_close` | terminal | yes | `session_id` | `server_agent_shell_close` |

- 12 tools are enabled by default; the five SFTP write tools are created but
  switched off. Turn one on in the **Tools** tab; a switched-off tool is refused
  at call time.
- `profiles_list` returns only the non-secret profile fields (including the
  `hasPassword` / `hasPassphrase` / `hasPrivateKey` flags), never vault values
  or preferences.
- `shell_open.agent` is optional. Omitted or blank values fall back to the SSE
  session's `initialize.clientInfo.name` (trimmed, at most 64 characters, no
  control characters), then to `mcp`.
- Unknown parameters are rejected with `invalid-input`. Uppercase MCP tool names
  are not accepted; use the names above.
- Built-in tool calls always bypass the MCP Hub's 60-second execute cache;
  they still update metrics and the hub log. The log records only the tool name,
  status and duration — never command text or terminal output. The discovery
  cache key includes both the authorization state and the current tool policy.

## AI terminals

`shell_open` opens a real PTY shell channel on the profile's SSH connection.
The session appears in the `server-manager` window as a tab titled
`<agent>-<name>-<seq>` (for example `Claude-login-check-1`); `seq` counts per
profile from 1 in memory and resets on app restart. If the window is not open,
the backend opens it on `/server-window?profile=<id>&sessionId=<id>` and
switches to the profile; if it is already open, the window is shown, focused
and switched to the terminal. A pending approval also brings the window forward.

### Terminal ownership and reconnect

- Each SSE session owns the terminals it opened (tracked per SSE session, not
  by display name). `shell_list` returns only that session's terminals, and
  `shell_run`, `shell_interrupt` and `shell_close` reject a `session_id` owned
  by another SSE session with `not-found`.
- A reconnect opens a new SSE session with an empty ownership set: it **cannot**
  list or control terminals opened by the previous connection. Those terminals
  remain open and visible in the app for the user, who can use, take over or
  close them in the UI; the new client only sees terminals it opens itself.
- Display names (`clientInfo.name`, `shell_open.agent`) are labels only and do
  not carry ownership across sessions.

### Display confirmation

AI terminal messages (session open/close, state/approval, output, exit and
focus requests) travel over a private IPC channel registered by the
`server-manager` webview through `server_agent_shell_subscribe`; they are not
broadcast on the app-wide event bus. Before showing an approval card, before
every command write, and before an interrupt write, the backend asks the UI to
confirm that the target terminal tab is actually rendered and visible
(`server_agent_shell_presented`, bound to the current private subscription).
Switching tabs, replacing the subscription, or destroying or hiding the window
cancels an outstanding confirmation, and the unconfirmed write is refused; a
confirmation from an earlier request or resize is never reused. If the window
cannot be shown, the command fails with `internal` instead of writing blindly.

### Tabs and shutdown

- Input in an AI tab is sent only while the user has taken over that session.
- Closing an AI tab calls `server_agent_shell_close`. Disconnecting the profile
  or closing the window closes every AI session on that profile. Later calls
  return `not-found` (closed) or `not-connected` (profile connection dropped).
- Manual user shells are unaffected. `reconnect` reconnects manual shells only;
  ended AI tabs show their end reason and are not auto-reconnected — the AI
  must call `shell_open` again.
- Sessions are not persisted: a shell channel ending, a window close or an app
  exit ends the terminal.

## AI file changes

The five SFTP write tools call `server_core::agent::change_*` instead of writing
directly. Each call resolves the profile's AI policy (the per-profile override,
otherwise the configured default — the same setting the AI terminal uses):

- `readonly`: refused with `policy-denied`, `detail.reason: "readonly"`.
- `full`: applied immediately.
- `approval`: a before/after change is sent to the `server-manager` window over
  the private IPC channel; the tool call waits up to 110 s for the user's
  **Apply** / **Reject** answer. The window is opened/focused if needed, and an
  unrendered or hidden card cannot be approved (`server_agent_change_presented`
  confirms the card is on screen; the window must still be visible when the
  decision arrives).

`change_write_text` and `change_edit_text` both produce the same FileDiff-style
before/after text diff (added/modified); `change_delete` diffs the old content
against an empty file (deleted); `change_rename` and `change_mkdir` carry no diff
and show a one-line summary. Each `FileDiff` carries `hunks` (three context
lines) and `fullHunks` (the whole file as context), so the approval card can
switch between the changed hunks and the whole file, in a single-column or a
two-column layout. `sftp_edit_text` replaces an exact `old_text` with
`new_text`: an empty `old_text` is refused, no match or multiple matches without
`replace_all: true` return `invalid-input`, and a no-op replacement is refused.
Both write paths use the mtime/size read at proposal time as an optimistic lock;
if the file changes while waiting (or a new file appears where none existed), the
change fails with `conflict-external-change` instead of overwriting. Deletes and
renames re-check the target before applying. A successful call returns
`{path, status, additions, deletions}`.

The approval card lists pending changes in arrival order; a change that is not
yet rendered does not start its 110 s countdown until the UI confirms it. Closing
or destroying the window cancels every pending change with `approval-denied`.
Pending changes are memory only and are not persisted or restored.

## Permission policies

Each AI session has one of three policies: `full`, `readonly` or `approval`.
New sessions inherit the per-profile override if one is set, otherwise the
configured default policy (initially `approval`). The policy is stored on the
session in memory and can be changed from the terminal overlay; the change
applies only to subsequent commands (an in-flight run or pending approval keeps
the policy it was evaluated under). The policy is enforced in Rust; MCP has no
tool to change a policy, approve an approval, take over or edit rules.

Evaluation order for the non-`full` policies:

1. `full`: allows every command, skips the blocklist and never asks for
   approval.
2. Blocklist: every entry is a Rust regular expression (case-sensitive).
   A match returns `policy-denied` with `detail.reason: "blacklist"` without an
   approval card. This applies to both `readonly` and `approval`.
3. `approval`: every remaining command shows an approval card with the command
   text and `[Allow]` / `[Deny]`. There is a 110-second timeout
   (`approval-timeout`); any other answer returns `approval-denied`. Taking over
   cancels the pending request as `taken-over`, destroying the window cancels it
   as `approval-denied`, and ending the session returns `not-connected`. Approval
   waiting does not count toward the command timeout.
4. `readonly`: after the blocklist, the command is strictly validated before
   matching the allowlist. Only bytes `[A-Za-z0-9 -./_|&;]` are accepted, with a
   2048-character limit; newlines, NUL, quotes, backslashes, redirection,
   `$()`, backticks, environment assignments, `&` and similar syntax are
   rejected with `policy-denied` / `unsafe-syntax`. `&&` and `||` are split as
   separate commands. Every pipeline segment must be non-empty and start with an
   allowlist entry on a whitespace boundary (literal prefix, not a regex), and
   must additionally belong to the built-in safe argument set (`pwd`, `ls`,
   `uname -a`, `wc -l`, `grep <word>` after a pipe, and so on). The allowlist
   can only narrow that set; an empty allowlist blocks every command.
   A non-matching command returns `policy-denied` with
   `detail.reason: "not-whitelisted"`.

### Running commands

- One `shell_run` at a time per session; a concurrent call returns
  `session-busy`.
- Default command timeout is 30 s; `timeout_ms` is clamped to 1 s–600 s.
- On exit, the exit status is captured with a per-run random marker printed by
  the shell (`printf '\036WH<token>:\037'` style, with the token split in two so
  terminal echo cannot match it). Only POSIX-compatible shells (bash/sh/zsh)
  are guaranteed to report the marker; other shells (fish, csh) run to timeout.
- Output is stripped of ANSI CSI sequences, NUL characters are removed, CRLF is
  normalized to LF, and at most 256 KiB is returned with a trailing
  `\n[output truncated]` suffix. The xterm pane still receives the raw stream.
- On timeout, takeover or interrupt the call returns the output captured so far
  instead of waiting forever; the remote process is not killed on timeout.

### Takeover and interrupt

- Turning on takeover from the overlay enables xterm input for the user. AI
  `shell_run` and `shell_interrupt` then fail with `taken-over`, a pending
  approval is cancelled as `taken-over`, and a run already executing returns
  immediately with the partial output, `exitCode: null`, `timedOut: false` and
  `takenOver: true`.
- Releasing takeover does not send Ctrl-C. If a foreground program is still
  running, the next AI command simply runs behind it and honestly times out or
  returns its output; the overlay tells the user to end the foreground program
  first.
- `shell_interrupt` sends Ctrl-C (no raw byte write tool exists), cancels any
  pending approval and returns the updated session snapshot.

## Settings and storage

On the **服务器管理** (`/servers`) page header, **AI 终端设置** opens a dialog
that loads the preferences and the server profiles:

- Default policy for new sessions.
- A per-profile override selector for each profile, with an "inherit" option.
  Inherited entries are omitted from the saved payload so the backend keeps the
  existing mapping; clearing every override sends an explicit empty mapping.
- Command allowlist (one literal command or prefix per line) and command
  blocklist (one regular expression per line). Blank lines are ignored, entries
  are trimmed and de-duplicated; each entry is at most 200 characters and each
  list at most 200 entries.

The same policy settings govern AI SFTP file changes (see **AI file changes**
above); `readonly` refuses file changes with `policy-denied` / `readonly`, and
`approval` uses the diff approval card in the server manager window.

Saving is atomic. An invalid regular expression returns `invalid-input` with
`detail: { index, entry }` where `index` is the zero-based index in the submitted
list; the dialog maps it back to the original line number and shows which line
is invalid. The dialog cannot save while loading, saving, or after a failed
load; stale load/save responses are ignored. Cancel discards edits. Nothing is
stored in `localStorage`.

The preferences live in `<data dir>/server/agent.json`:

```json
{
  "version": 1,
  "defaultPolicy": "approval",
  "profilePolicies": {},
  "whitelist": ["ls", "pwd", "cat", "..."],
  "blacklist": ["rm\\s+-rf\\s+/", "\\bshutdown\\b", "..."]
}
```

- Missing fields fall back to defaults; an unknown `defaultPolicy` falls back to
  `approval`; a file with another version or unparseable JSON is moved aside to
  `agent.json.bak-<unix>` (with a UUID suffix if that name is taken) and
  defaults are used.
- Writes go through `agent.json.tmp` → `sync_all` → rename under a process-wide
  lock, so no `.tmp` file is left behind.
- The defaults include a read-only allowlist of common inspection commands and
  a blocklist of dangerous patterns (fork bombs, `mkfs`, `dd ... of=/dev/`,
  `shutdown`/`reboot`, `chmod -R 777 /`, `curl ... | sh`, and similar).

## Commands

There are 15 `server_agent_*` Tauri commands registered in the four command
lists. Eleven are the original contract (`shell_open`, `shell_run`,
`shell_interrupt`, `shell_close`, `shell_takeover`, `shell_set_policy`,
`shell_approve`, `shell_list`, `shell_state`, `prefs_get`, `prefs_set`); four
are UI-only for the private channel: `server_agent_shell_subscribe`,
`server_agent_shell_presented`, `server_agent_change_presented` and
`server_agent_change_approve`. The invoke guard limits terminal commands to the
`server-manager` webview (and its host window); `prefs_get`/`prefs_set` are
limited to `main`, and `server_write`/`server_resize` are also limited to the
`server-manager` window. The guard checks the actual calling webview, not a
payload label.

MCP clients never call these commands directly; the built-in provider calls
the `server_core::commands` and `server_core::agent::change_*` functions
in-process. Agent terminal and file-change events are delivered on the private
channel rather than on app-wide events. The manual terminal keeps the existing
`server:output` and `server:exit` events.

## Errors

| Code | Meaning |
| --- | --- |
| `taken-over` | The user took over, or a takeover cancelled the run/approval |
| `policy-denied` | Blocked by policy; `detail.reason` is `blacklist`, `not-whitelisted` or `unsafe-syntax` |
| `approval-denied` | The user denied the command, or the approval was cancelled |
| `approval-timeout` | 110 s passed without an answer |
| `session-busy` | Another `shell_run` is in progress for that session |
| `invalid-input` | Empty/invalid command, name, regex or preference value; `detail.index`/`entry` for regexes; unmatched/ambiguous exact replacement or unchanged content |
| `conflict-external-change` | The remote file changed, disappeared or appeared while an AI change was waiting; nothing was written |
| `not-found` | Unknown session, or a session owned by another SSE session, or an unknown `requestId` |
| `not-connected` | The session was closed or the profile connection ended |
| `vault-locked` | The credential vault is locked; unlock it in the app first |
| `host-key-unknown` / `host-key-mismatch` | Confirm or forget the host key in the server window first |
| `connect-timeout` / `internal` | Connection or window/presentation failure |

All six new codes (`taken-over`, `policy-denied`, `approval-denied`,
`approval-timeout`, `session-busy`, `invalid-input`) are present in the Rust
`ServerErrorCode`, the TypeScript union and runtime set, and the
`serverErrorKey` mapping.

## Limits

- POSIX shells only for the exit marker; fish/csh fall back to timeout.
- No raw byte write tool (only `shell_run` and `shell_interrupt`).
- Sessions are not persisted or restored after app restart; reconnect in the
  UI only reconnects manual shells.
- One in-flight command per AI session; approval timeout 110 s; command timeout
  up to 10 minutes; output limited to 256 KiB.
- Terminal ownership is bound to one SSE session; a reconnect cannot take over
  old terminals.
- Vault unlocking and host-key trust stay in the UI; no MCP bypass exists.
- `profiles_list` exposes no secrets and excludes preferences.
- Read-only mode intentionally allows a small, fixed argument set; adding an
  allowlist prefix can only narrow it.
- There is no MCP tool to approve, take over, change policies or edit rules.
- AI file changes need readable UTF-8 text up to 2 MiB for a text diff; binary
  or oversized old files show a no-diff notice. Pending changes are memory only,
  time out after 110 s, and are cancelled when the server manager window closes.
- The provider targets Windows acceptance while keeping the code
  cross-platform.

## Wiring this module into another app

1. Keep `src-tauri/server-core` and `src-tauri/src/mcphub` together; the
   built-in provider calls `server_core::commands` through
   `app.state::<ServerState>()`.
2. Register the 15 `server_agent_*` commands in `invoke.rs`, `build.rs`,
   `capabilities/default.json` and `permissions/autogenerated/*.toml`.
3. Keep `server-manager` in the capability window list, and the invoke guard
   limiting terminal commands to that window.
4. Point `server_core::paths::CONFIG_DIR` at the shared data directory so
   `server/agent.json` sits next to `servers.json`.
5. Copy `src/pages/servers`, `src/pages/server-window`,
   `src/components/servers/agent-terminal`, `src/hooks/use-server-agent-shells.ts`
   and the server/mcp-hub command wrappers.

## Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| `servers` tools absent from `tools/list` or `discover` | No token, token scope does not include `servers`, explicit `[]`, or POST uses a different token than the SSE connection |
| `forbidden: Authorized SSE session required` | The call reached the built-in provider without the built-in capability |
| SFTP write tools fail as disabled | They are off by default; enable them in **Tools** |
| SFTP file change returns `conflict-external-change` | The remote file changed (or appeared) while the approval card was waiting; retry from fresh content |
| An approval card never appears / times out | `server-manager` could not be opened or stayed hidden, or the request was left unanswered for 110 s |
| `taken-over` | Takeover is on — release it in the overlay, or the user is typing |
| `not-found` for a session id | It belongs to another SSE session or has been closed |
| `internal` about the terminal window | `server-manager` is minimized/destroyed or the webview did not confirm the visible pane |
| `shell_run` times out with no exit code | Non-POSIX shell, or a foreground program is blocking the shell |
| `vault-locked` / `host-key-*` | Unlock the vault or confirm the host key in the server window first |
| "Invalid regular expression on line N" in settings | Fix the blacklist entry on that line; blank lines are skipped but still counted |
