# Server Manager

The **服务器管理** (Server manager) page is an SSH/SFTP client. It sits in the
sidebar under **其他** (Other): the picker lists profiles and recent connections,
and every server opens as a **tab** inside one shared window, not in a window of
its own.

The module is adapted from [XTerm](https://github.com/rockytkg/XTerm) (MIT) and
the engine is [`src-tauri/server-core`](../../src-tauri/server-core), built on
`russh` — pure Rust, no system libssh and no OpenSSL.

## Windows and routes

| Route | Renders |
| --- | --- |
| `/servers` | The picker: profiles, state, recent connections |
| `/server-window` | The manager window (label `server-manager`), any number of server tabs |

`openServerWindow(profileId)` focuses the existing window and emits
`server-open-profile` to it rather than creating another. On first creation the
profile id travels in `?profile=`; after that, tabs are opened by the event. Each
server tab carries five views — **终端** (Terminal), **XFTP**, **监控**
(Metrics), **浏览器** (Browser) and **端口转发** (Port forwarding) — and the
terminal view has one sub-tab per shell.

Closing a tab calls `server_connection_close`; closing the window closes every
profile first and then destroys it.

## Connecting

```
SshTab.connectTab(tabId)
  → server_connect { profileId, cols, rows, trustHostKey }
       ConnectionManager::connect_shell
         per-profile connect lock
         ensure_connection: reuse a live handle, else
            host key lookup → russh connect (15 s)
            authenticate (password | private key)
            record the key if trustHostKey and it was unknown
            insert into the pool, start the metrics sampler
         open_shell: session channel → request_pty → request_shell
       → { sessionId, connectionId, reused }

reader task → emit "server:output" { sessionId, data: base64 }
xterm onData → server_write { sessionId, data: base64 }
```

**One connection per profile, many channels.** Every shell tab and the SFTP
subsystem share the profile's single SSH connection; `reused` reports whether the
connect attached to an existing one. A per-profile async lock prevents two tabs
from racing into two handshakes.

| Tuning | Value |
| --- | --- |
| Connect timeout | 15 s |
| Write timeout | 30 s |
| Disconnect timeout | 5 s |
| Keepalive | 30 s interval, three missed replies |
| PTY type | profile setting, default `xterm-256color` |
| Initial size | the xterm grid; 80 × 24 when unknown |

Authentication is a password or a private key (optionally with a passphrase) —
**no SSH agent, no keyboard-interactive, no certificates**. Host keys are trusted
on first use, recorded per **profile id** — so editing a profile's host keeps the
old fingerprint and produces a permanent mismatch until the key is forgotten.

## Files

The SFTP pane is two-sided: the local half is served by `server_local_*`
commands, the remote half by `server_sftp_*`. Transfers are queued:

```
server_transfer_start { profileId, direction, sources, targetDir, conflictPolicy }
  → prepare: stat, resolve conflicts, scan both sides
  → register + spawn worker (semaphore slot from prefs)
       create remote directories
       per file: open "<target>.part", read 32 KiB, write, checkpoint
       finalize: rename ".part" over the target
  → "server:transfer-progress" (≤10/s) … "server:transfer-done"
```

| Property | Value |
| --- | --- |
| Chunk | 32 KiB |
| Concurrency | `prefs.maxConcurrentTransfers`, 1–10, default 3 — read once, so a change needs a restart |
| Pause / cancel | atomic flag checked per chunk |
| Resume | from the `.part` file's size |
| Progress throttle | 100 ms |
| Finished rows kept | 200 |
| Remote listing cap | 5 000 entries |
| Text preview | 2 MiB |
| Read-only preview | 64 MiB |

Remote paths are normalised lexically (`//`, `.`, `..` collapsed, never above
`/`); symlinks are listed but never followed, and a recursive delete unlinks
them. Downloaded names are sanitised for Windows.

### Remote text editing

Double-clicking a text file opens it in the remote file dialog; **Edit** in the
file's context menu (or the dialog's own **Edit** button) opens the editor
directly. Selecting several text files and choosing **Edit** opens them as tabs
at the top of the dialog. The editor is codelet's standalone CodeMirror editor —
the same view the Notes and Project pages use — with the editor theme,
typography and line-number preferences; the dialog has no sidebar or search.
**Save** calls `server_sftp_write_text` with the `modifiedAt` and `size` the
file was read with. When the remote file no longer matches (it changed,
disappeared, or a new target appeared), nothing is written and the save fails
with `conflict-external-change`; the dialog offers **Reload** to read the
current content again. Only UTF-8 files up to 2 MiB can be edited (`read_text` /
`write_text` reject anything else).

### Remote file preview

Double-clicking a non-text file whose extension maps to a preview engine (video,
audio, image, PDF, office document, archive and the rest of the space-preview
formats) opens it read-only in the remote preview dialog. It reuses the same
viewers and tab strip as the text dialog, with no editing controls. The bytes
are read with `server_sftp_read_bytes` — at most 64 MiB, larger files fail with
`file-too-large` — and handed to the engine as a Blob, so nothing is downloaded
or staged on disk. Files whose type has no engine keep the "cannot be previewed"
notice.

## Metrics

The monitor runs a fixed POSIX shell script on a fresh exec channel of the same
connection once a second: `/proc/stat`, `/proc/meminfo`, `/proc/net/dev`,
`/proc/diskstats`, `/proc/loadavg`, `/proc/uptime`, `df -kP /`, `df -iP /` and
process/thread counts. History holds 300 samples; the sampler stops after three
consecutive failures and does not restart until the connection is reopened. It
starts with the connection, not when the tab is opened.

## Port forwarding

Each server tab has a **端口转发** (Port forwarding) view built on the profile's
single SSH connection. Two rule kinds exist:

| Kind | Listens on | Forwards to | SSH request |
| --- | --- | --- | --- |
| **本地转发** (Local, `-L`) | this machine, `127.0.0.1` by default | a target reachable from the server | `direct-tcpip` per connection |
| **远程转发** (Remote, `-R`) | the server, at its chosen bind address | a target reachable from this machine | `tcpip-forward` + `forwarded-tcpip` |

- A local rule with no explicit local port prefers the remote target's port
  (so `127.0.0.1:8080` usually stays `8080`) and falls back to a free loopback
  port when it is taken; an explicit local port that is occupied fails with an
  error instead of silently moving. A remote rule without a port asks the
  server to assign one.
- Every accepted local connection opens its own `direct-tcpip` channel.
  Remote channels are routed to their local target by port through a
  per-profile registry shared with the SSH client handler; unknown
  remote-forward ports are refused.
- Rules start when enabled; manual rules start automatically when the profile
  connects, and every listener stops when the connection closes or drops (a
  watcher checks the connection every 2 s). A stopped rule stays listed.
- **Persistence is opt-in.** The pin button (or the checkbox in the add/edit
  dialog) writes the rule to `forwards.json`; persisted rules survive restarts
  and start automatically on connect. A rule created by the browser is an
  **auto** rule: memory only, released when no browser tab holds it or the
  connection detaches, and promoted to a manual rule if the user persists or
  edits it.
- Editing an auto rule turns it into a manual rule. Removing an auto rule while
  its browser tab still needs it makes the next navigation create a fresh one.

## Tunneled browser

A server tab's **浏览器** (Browser) view is a tabbed browser whose traffic goes
through the profile's SSH connection. Entering any `http` / `https` address (any
host or IP) calls `server_forward_ensure_auto` for the address's host and port,
gets a local auto rule, and opens the tab on the rewritten loopback URL while
showing both addresses in a strip below the toolbar:

```
Remote  http://127.0.0.1:8080/     →   Local  http://127.0.0.1:8080/
```

- The same webview machinery as the main browser page is reused, but the tab
  webviews are created as children of the `server-manager` window; tab state
  and cleanup are scoped per window, so the main page's tabs and a server's
  tabs never sweep each other.
- Auto rules are shared per target and leased by navigation owner ids; closing
  a tab, navigating to another target, or unmounting the server view releases
  the lease. While the tab is open its local address also appears in the port
  forwarding view.
- Opening a target that already has a local rule — manual or auto — reuses
  that rule (a manual rule takes precedence and is started if it was stopped)
  instead of creating a second rule on another port. Clicking "open in browser"
  on a tab that is already on the same target activates that tab.
- The browser view requires a connected profile. A drop keeps the tabs but
  their local listeners stop; reloading (or resubmitting the address) ensures
  the rule again after reconnecting.
- Rewriting the address to localhost has limits: the `Host` header, cookies
  and origin are the loopback address. Plain HTTP services work; HTTPS to a
  hostname or IP certificate fails validation because the browser connects to
  `127.0.0.1`, and absolute redirects or links to the real remote host bypass
  the tunnel. Use the main browser page for ordinary websites.

## AI terminals

The shell area also hosts AI-controlled terminals opened through MCP Hub's
built-in `servers` provider (see [MCP_SERVERS.md](./MCP_SERVERS.md)). Each AI
session is a real PTY shell channel on the profile's connection, shown as a tab
titled `<agent>-<name>-<seq>`; the sequence counts per profile in memory and
resets on app restart. Opening a session or raising an approval focuses the
window and switches to the tab.

- The overlay above an AI tab shows an AI badge, the title, the policy selector
  (full / read-only / approval), the takeover toggle and, while an approval is
  pending, the command text with Allow / Deny and a countdown (110 s timeout).
- xterm input is sent only while takeover is on; otherwise keystrokes are
  ignored and the overlay says AI is in control.
- AI session messages and output travel over a private IPC channel between the
  backend and the `server-manager` webview (`server_agent_shell_subscribe` /
  `server_agent_shell_presented`), not on app-wide events. Before an approval
  card or any AI write, the backend requires the visible tab to confirm a fresh
  presentation; switching tabs or hiding the window cancels it.
- Closing an AI tab closes the session; disconnecting the profile or closing the
  window closes every AI session on it. Reconnect only reconnects manual shells;
  ended AI tabs stay ended and the AI must open a new session.
- Policies, allowlist and blocklist are edited from the **AI 终端设置** (AI
  terminal settings) button in the `/servers` page header and stored in
  `server/agent.json` (see [MCP_SERVERS.md](./MCP_SERVERS.md)).

## AI file changes

The MCP `servers` provider's SFTP write tools (`sftp_write_text`,
`sftp_edit_text`, `sftp_delete`, `sftp_rename`, `sftp_mkdir`) follow the profile's
AI policy (`full`, `readonly` or `approval`; the per-profile override or the
default, the same setting the AI terminal uses).

- `readonly` refuses every file change with `policy-denied` / `reason: "readonly"`.
- `full` applies the change immediately.
- `approval` stages the change first: the backend opens/focuses the
  `server-manager` window, sends the proposal on the private IPC channel and
  waits up to 110 s for the answer. The window shows one modal approval card with
  the operation kind, an Added/Modified/Deleted/Renamed badge and a before/after
  diff rendered by the Git page's diff viewer (`sftp_write_text` and
  `sftp_edit_text` produce the same text diff; `sftp_delete` compares the old
  content with an empty file; renames, folders and `mkdir` show a one-line
  summary). The diff toolbar switches between a single-column and a two-column
  (side by side) layout and between the changed hunks and the whole file
  (`fullHunks` keeps the file's full text as context). **Apply** / **Reject**
  answer the request; the card refuses to close until answered, times out after
  110 s, and is cancelled if the window is destroyed or hidden. The UI confirms
  the card is rendered with `server_agent_change_presented` before an answer is
  accepted, and the window must still be visible when the backend applies the
  change.
- An approval decision is not reused: each tool call is a single change. A
  blocked or failed apply (for example the remote file changed while waiting,
  or a rename target appeared) returns `conflict-external-change` /
  `not-found`, and the AI sees the error.
- The approval card lives in the server-manager window, so a change can bring
  that window to the front even when it was closed. Pending changes are memory
  only; closing the window cancels them with `approval-denied`.

## Commands and events

| Group | Commands |
| --- | --- |
| Profiles | `server_profiles_list`, `server_profile_create`, `server_profile_update`, `server_profile_delete`, `server_profile_reorder` |
| Secrets and keys | `server_secret_set`, `server_secret_clear`, `server_host_key_get`, `server_host_key_forget`, `server_host_key_trust_pending` |
| SSH | `server_connect`, `server_write`, `server_resize`, `server_disconnect`, `server_connection_close`, `server_sessions_list`, `server_connection_state` |
| SFTP | `server_sftp_home`, `_list`, `_stat`, `_mkdir`, `_rename`, `_delete`, `_read_bytes`, `_read_text`, `_write_text` |
| Local | `server_local_home`, `_list`, `_mkdir`, `_rename`, `_delete` |
| Transfers | `server_transfer_start`, `_pause`, `_resume`, `_cancel`, `_list` |
| Monitor and prefs | `server_metrics_history`, `server_prefs_get`, `server_prefs_set` |
| Port forwarding | `server_forward_list`, `server_forward_add`, `server_forward_update`, `server_forward_remove`, `server_forward_start`, `server_forward_stop`, `server_forward_set_persisted`, `server_forward_ensure_auto`, `server_forward_release_auto` |
| AI terminal | `server_agent_shell_open`, `_run`, `_interrupt`, `_close`, `_takeover`, `_set_policy`, `_approve`, `_list`, `_state`, `_subscribe`, `_presented`; `server_agent_prefs_get`, `server_agent_prefs_set` |
| AI file changes | `server_agent_change_presented`, `server_agent_change_approve` |

| Event | Payload |
| --- | --- |
| `server:output` | `{ sessionId, data }`, base64 |
| `server:exit` | `{ sessionId, reason }` |
| `server:transfer-progress` | `{ transferId, profileId, transferred, total, bytesPerSec, state }` |
| `server:transfer-done` | `{ transferId, state, error }` |
| `server:metrics` | `{ profileId, sample }` |
| `server:forwards-changed` | `{ profileId }` |
| private channel | `{ kind: "change", payload: SftpChange }`, `{ kind: "changeDone", payload: { requestId } }` |

Connection state is polled rather than emitted (the picker every 5 s, the metrics
tab every 2 s). Shell output is one event per data frame — heavy output is chatty
because nothing batches it. AI terminal messages are **not** on these events: they
use the private IPC channel registered by `server_agent_shell_subscribe` (see
[MCP_SERVERS.md](./MCP_SERVERS.md)).

## Data layout

```
<data dir>/server/
├── servers.json       # { version: 2, profiles: [...], prefs: {...} }
├── known_hosts.json   # { version: 1, records: { <profileId>: HostKeyRecord } }
├── forwards.json      # { version: 1, rules: [...] } — persisted port-forward rules
└── agent.json         # AI terminal rules: default policy, profile overrides, allowlist, blocklist
```

`servers.json` holds no secret. Passwords, passphrases and inline private keys
live in the credential vault (`servers` module, keyed by profile id), and each
profile carries `hasPassword` / `hasPassphrase` / `hasPrivateKey` instead. The UI
masks the fields; editing a profile leaves an empty box to keep the stored value
and accepts a value to replace it or an explicit clear. Neither the list response
nor the file ever contains a secret. The vault is unlocked through the global
dialog when a connection, a copy or a secret write needs it; a locked vault
returns `vault-locked` and the caller retries once after unlocking. Deleting a
profile removes its vault entries with it.

The OS keyring is read only by the one-time v1 migration: a v1 entry is moved
into the vault and then removed from the keychain. A v1 `privateKeyPath` file is
read into the vault but left on disk.

The files are written atomically (`servers.json.tmp`, `sync_all`, rename under a
process-wide lock); an unparseable file is moved aside to
`servers.json.bak-<unix>` and replaced with defaults.

Host keys are a per-profile trust-on-first-use record: `SHA256:<base64>` plus
algorithm, host, port and the time it was trusted.

## Limits

- **No SSH agent, no keyboard-interactive, no certificates.**
- **No chmod, chown, symlink creation or server-side copy** in the SFTP pane.
- **Linux metrics only** — the sampler reads `/proc`.
- **The transfer queue is process memory.** Rows vanish on restart; the `.part`
  files still allow an offset-based resume when the same transfer is started
  again.
- **A profile whose host changed keeps the old host key** until it is forgotten.
- `server_write` accepts 1 MiB per call; text preview and editing are 2 MiB; a
  read-only remote preview reads up to 64 MiB.
- AI terminals live only as long as the shell channel: no persistence, no
  reconnect and no restore after restart; per-command output is capped at
  256 KiB after ANSI/CRLF cleanup; read-only mode allows only the built-in safe
  command and argument subset.
- AI file changes require UTF-8 text up to 2 MiB for a text diff. Binary or
  oversized old files are shown as having no text diff, and pending approval
  cards are memory only (cancelled when the window closes).
- Port forwarding supports local (`-L`) and remote (`-R`) TCP rules only — no
  dynamic SOCKS and no Unix sockets. Remote binds depend on the server's
  forwarding policy (`AllowTcpForwarding`, `GatewayPorts`).
- Auto forward rules are memory only; only persisted manual rules are written
  to `forwards.json`, and they are never removed automatically.
- The tunneled browser rewrites addresses to localhost: HTTPS certificates for
  hostnames or IPs fail validation, and absolute redirects or links to the
  real remote host bypass the tunnel.

## Wiring this module into another app

1. Add `server-core` to `src-tauri/Cargo.toml` and expose the `server_*` and
   `server_agent_*` commands through `invoke.rs`, `build.rs` and
   `capabilities/default.json`, keeping the invoke guard that limits terminal
   commands to `server-manager` (and preferences to `main`).
2. Add `server-manager` to the capability window list.
3. Set `server_core::paths::CONFIG_DIR` in setup and register `ServerState`.
4. Copy `src/pages/servers`, `src/pages/server-window` and `src/lib/servers`.
5. Add the sidebar entry — in this app the `servers` group is deliberately not in
   `GROUP_ORDER`, so the entry falls into **其他**.

## Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| `host-key-unknown` on first connect | No record yet — confirm the fingerprint and trust it |
| `host-key-mismatch` even with trust requested | The server rekeyed, or the profile's host was edited; forget the key first |
| `auth-failed` with `missing-credential` | The profile has an empty password or key |
| `auth-failed` with `remainingMethods` | Password auth is disabled on the server — use a key |
| `not-connected` mid-session | The connection dropped or a write timed out; reconnect |
| Profiles disappear after an edit | `servers.json` failed to parse and was moved to `.bak` |
| Metrics stay at "Waiting for data…" | Not a Linux host, `/proc` unreadable, or the sampler stopped after three failures |
| "The directory has too many entries to list." | More than 5 000 entries — navigate by path |
| "The remote file is not valid UTF-8." | A binary file was opened in the text editor |
| A transfer stays `pending` | Every concurrency slot is held by other transfers |
| `conflict-requires-choice` | The `ask` policy reached the backend directly |
| AI commands fail with `taken-over` / `policy-denied` | Takeover is on, or the session policy blocks the command; release takeover or review the rules |
| Save fails with `conflict-external-change` | The remote file changed, disappeared or appeared since it was read; use **Reload** and save again |
| AI file change cards never appear / time out | The `server-manager` window could not be shown or the approval was left unanswered; reconnect or retry the tool call |
| An AI tab disappears after reconnect | AI sessions are not persisted; only manual shells reconnect — open a new AI session |
| "not allowed by ACL" | Missing from `build.rs` or `capabilities/default.json` |
| A browser tab says "not connected" | The profile is not connected; reconnect the server first |
| A local forward fails with "Could not listen" | The requested local port is in use; clear the local port to pick a free one |
| A remote forward is refused | The server disallows TCP forwarding, or the bind address/port conflicts |
| HTTPS through the tunneled browser shows a certificate error | The page was rewritten to `127.0.0.1`; use the main browser page instead |
