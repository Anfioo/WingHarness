[Root](../CLAUDE.md) > **src-tauri**

# Backend Module (src-tauri)

## Responsibilities

Everything the webview cannot do: the filesystem, the pseudo-console, the tray,
theme font loading, the config and data directories, and the update download.
Built with Tauri v2 + Rust.

## Entry Points

- **Entry**: `src/main.rs` — calls `wingharness_lib::run()`
- **App Logic**: `src/lib.rs` — the plugin list, the `.setup()` hook, and
  `all_commands!`
- **Build Script**: `build.rs` — the ACL guard (see below)
- **Build Config**: `Cargo.toml`; `tauri.conf.json`, with
  `tauri.dev.conf.json` overriding the identifier for dev builds

```bash
pnpm tauri dev     # Development build
pnpm tauri build   # Production bundle
cargo check        # Called from this directory; faster for Rust-only edits
```

## Command Surface

The application's own commands, grouped by module (each workspace crate lists
its own; `all_commands!` in `src/invoke.rs` is the authoritative total):

| Module                                      | Commands                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Count |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| `commands/codeg.rs`                         | `codeg_browser_apply_theme`, `codeg_browser_close`, `codeg_browser_close_all`, `codeg_browser_devtools`, `codeg_browser_navigate`, `codeg_browser_open`, `codeg_browser_reload`, `codeg_browser_set_bounds`, `codeg_browser_set_visible`, `codeg_browser_url`, `codeg_install_clear`, `codeg_install_finish`, `codeg_install_read_archive`, `codeg_install_write_file`, `codeg_release_check`, `codeg_restart`, `codeg_set_language`, `codeg_start`, `codeg_state`, `codeg_stop` — the server, the installed archive and the child webview behind the Codeg page                                                                                                                                                                                                                                                                                                                                                       | 20    |
| `archive-core` (over the crate)             | `archive_enqueue_compress`, `archive_enqueue_extract`, `archive_integration_associate`, `archive_integration_set`, `archive_integration_status`, `archive_launch_drain`, `archive_settings_get`, `archive_settings_set`, `archive_task_cancel`, `archive_task_logs`, `archive_task_remove`, `archive_task_set_destination`, `archive_task_set_password`, `archive_task_start`, `archive_tasks_clear`, `archive_tasks_snapshot`, `archive_tool_status` — the extraction and compression queue, the 7-Zip probe, the settings file and the Explorer integration behind the Archive page                                                                                                                                                                                                                                                                                                                                  | 17    |
| `commands/argus.rs`                         | `argus_connections_close`, `argus_connections_list`, `argus_history_clear`, `argus_history_moment`, `argus_history_range`, `argus_history_series`, `argus_history_usage`, `argus_icon`, `argus_kill_process`, `argus_kill_process_tree`, `argus_process_details`, `argus_refresh`, `argus_service_control`, `argus_service_manage`, `argus_service_start_type`, `argus_service_status`, `argus_services_console`, `argus_services_list`, `argus_set_background_monitoring`, `argus_set_efficiency`, `argus_set_interval`, `argus_set_pinned_ports`, `argus_set_priority`, `argus_settings_get`, `argus_settings_set`, `argus_snapshot_start`, `argus_snapshot_stop`, `argus_startup_list`, `argus_startup_set_enabled` — the task manager page's sampling channel, process icons, process, service and connection actions, recorded history, background monitoring, startup items, favorite ports and optional service | 29    |
| `commands/autostart.rs`                     | `autostart_get`, `autostart_is_admin`, `autostart_repair`, `autostart_restart_as_admin`, `autostart_run_now`, `autostart_set`, `autostart_status` — the Settings window's Startup section: login registration, the administrator task, the elevation restart and the module startup run                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | 7     |
| `commands/backup/mod.rs`                    | `backup_apply`, `backup_cancel`, `backup_cancel_restore`, `backup_cleanup`, `backup_create`, `backup_history`, `backup_plan`, `backup_preflight`, `backup_restore_status`, `backup_schedule_restore`, `backup_status`, `backup_take_ui_settings`, `backup_verify` — the backup window's create/restore lifecycle, its `backup:*` event stream and the restore-mode window                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | 13    |
| `commands/config.rs`                        | `get_config`, `save_config`, `set_data_dir`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | 3     |
| `commands/db.rs`                            | `db_apply_edits`, `db_cancel`, `db_completion`, `db_connect`, `db_connected`, `db_databases`, `db_ddl`, `db_disconnect`, `db_execute`, `db_explain`, `db_finish_transaction`, `db_history`, `db_object_ddl`, `db_queries`, `db_query_delete`, `db_query_read`, `db_query_write`, `db_remove_history`, `db_save_settings`, `db_save_sources`, `db_save_window_tabs`, `db_schema_objects`, `db_schemas`, `db_set_manual_commit`, `db_set_password`, `db_settings`, `db_sources`, `db_statements`, `db_table_details`, `db_table_page`, `db_tables`, `db_test`, `db_window_tabs`                                                                                                                                                                                                                                                                                                                                          | 33    |
| `commands/devtools.rs`                      | `open_devtools`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | 1     |
| `commands/file_preview.rs` (over the crate) | `preview_metadata`, `preview_bytes`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | 2     |
| `fonts/mod.rs`                              | `fonts_list`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | 1     |
| `commands/local_shell.rs`                   | `local_shell_kill`, `local_shell_list_fonts`, `local_shell_resize`, `local_shell_start`, `local_shell_write`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | 5     |
| `commands/memory.rs`                        | `memory_status`, `memory_trim` — the title bar's process-tree memory read and working-set cleanup                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | 2     |
| `commands/notes.rs`                         | `notes_delete`, `notes_list`, `notes_mkdir`, `notes_rename`, `notes_write`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | 5     |
| `commands/project_fs.rs`                    | `project_delete`, `project_info`, `project_mkdir`, `project_move`, `project_read`, `project_tree`, `project_write` — each takes the project `root` as its first argument                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | 7     |
| `commands/projects.rs`                      | `project_active`, `project_forget`, `project_recent_list`, `project_remember`, `project_set_active`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | 5     |
| `commands/runtime.rs`                       | `runtime_read_archive`, `runtime_target`, `runtime_write_file` — the runtime installer's file bridge (fetching and unpacking happen in the frontend)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | 3     |
| `commands/scoop.rs`                         | `scoop_apply_location`, `scoop_installed`, `scoop_plan_run`, `scoop_prepare_install`, `scoop_search`, `scoop_status` — the fixed link, user environment variables and generated `.cmd` scripts behind the Scoop page                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | 6     |
| `space-preview-core` (over the crate)       | `sp_agent_set_enabled`, `sp_agent_status`, `sp_cancel_file_navigation`, `sp_file_icon`, `sp_hide_preview`, `sp_initial_paths`, `sp_inspect_file`, `sp_list_directory`, `sp_navigate_file_selection`, `sp_open_preview`, `sp_preferences_get`, `sp_preferences_save`, `sp_probe_presentation`, `sp_read_html_resource`, `sp_read_prefix`, `sp_read_range`, `sp_render_presentation`, `sp_write_text`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | 18    |
| `commands/theme.rs`                         | `theme_fonts_css`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | 1     |
| `commands/tray.rs`                          | `quit_app`, `show_main_window`, `tray_menu_set_expanded`, `update_tray_menu`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | 4     |
| `commands/tray_apps.rs`                     | `tray_apps_list`, `tray_apps_save` — the Scoop shortcuts behind the tray's apps menu, and the user's pin, hide and order lists                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | 2     |
| `commands/updater.rs`                       | `cancel_update_download`, `check_for_update`, `download_and_install_update`, `is_update_download_active`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | 4     |
| `commands/vault.rs`                         | `vault_change_password`, `vault_init`, `vault_list`, `vault_lock`, `vault_migrate`, `vault_migration_status`, `vault_remove`, `vault_reveal`, `vault_set`, `vault_status`, `vault_touch`, `vault_unlock` — the credential vault window, its session and events, and the one-shot migration of the four module crates                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | 12    |

`commands/fs_guard.rs` is not a command module: it is the path guard every
frontend-supplied path goes through, so neither the notes store nor the project
tree can be walked out of its root.

## The Four Lists

A command is only callable once it is named in all four of these, and only
`build.rs` cross-checks any of them:

| List       | File                               | What it is                                              |
| ---------- | ---------------------------------- | ------------------------------------------------------- |
| Handler    | `src/invoke.rs`                    | `all_commands!` — the single `generate_handler!` list   |
| Guard      | `build.rs`                         | `const COMMANDS` — mirrors the handler list             |
| Capability | `capabilities/default.json`        | `allow-<command>` entries granted to this app's windows |
| Permission | `permissions/autogenerated/*.toml` | One file per command, referenced by the capability      |

`build.rs` fails the build when the handler list and `COMMANDS` disagree. The
other two it cannot see, so a command added to the first two and not to the last
two compiles and then fails at runtime with "not allowed by ACL".

### Adding a command

1. Write it in `src/commands/<module>.rs` with `#[tauri::command]`
2. Add it to `all_commands!` in `src/invoke.rs`
3. Add its name to `COMMANDS` in `build.rs`
4. Add `"allow-<command>"` to `capabilities/default.json`
5. Add the matching `permissions/autogenerated/<command>.toml`
6. Wrap it in `src/commands/services/<domain>/` and re-export from
   `src/commands/index.ts` — see [../src/CLAUDE.md](../src/CLAUDE.md)

Why the ACL matters here: without an application manifest of its own, Tauri
checks access control only for plugin commands, so _every_ application command
becomes callable from _any_ webview. With the manifest in place the capability
grants these permissions to `main`, `about`, `settings`, the `tray-menu` popup,
the `preview` window, the `database-*` data source windows and the `project-*`
project windows only, and the caller's origin additionally has to match.

## Config and Data Directory

- `src/config/mod.rs` is deliberately plain `std` + `serde_json`, with no Tauri
  handle, so it stays usable from tests and tools
- `config.json` holds the per-app settings: the Codex switch preferences, and
  the outbound proxy. It holds no project —
  projects are their own store, below — and the preview's own preferences are
  `preview.json`, not here
- The proxy has three modes (`none`, `system`, `custom`) and is written into
  `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` (and `NO_PROXY`) at startup and
  again on save, so every reqwest client built afterwards and every spawned tool
  picks it up without knowing about the setting. `config::apply_proxy_env` owns
  this: `none` sets `NO_PROXY=*`, `system` clears the environment so the OS
  proxy answers, and `custom` writes the configured URL. The updater's separate
  reqwest 0.13 gets `system-proxy`/`socks` through feature unification in the
  root `Cargo.toml`; `save_config` also rebuilds moin's client
- `src/projects/mod.rs` is the project store: `<data dir>/projects.json`, with
  the recent list and the active project. It is plain `std` + `serde_json` for
  the same reason as `config`, and the backend never guesses a root from it —
  every project command is told its root
- `data-dir.txt` is a pointer file in the _default_ config directory naming the
  directory actually in use. It lives there on purpose: it has to be found before
  the app knows where anything else is
- The Scoop page keeps two fixed links in the _default_ config directory —
  `ScoopCurrent` and `ScoopGlobalCurrent` — each a junction to a real `scoop` /
  `scoopg` folder; `SCOOP` / `SCOOP_GLOBAL` in `HKCU\Environment` hold the links.
  `commands/scoop.rs` owns the links, the variables and the generated scripts
  under `<data dir>/scoop-page`; its installer is the bundled
  `resources/scoop/install.ps1` (Unlicense). See
  [../docs/features/SCOOP.md](../docs/features/SCOOP.md)
- `config::dir()` is where every piece of persisted state goes — notes, cached
  fonts, config, projects, `preview.json` and the converted presentation PDFs. It
  is resolved once at startup, so changing it takes effect after a restart
- `config::init(dir)` is called from `.setup()`; nothing injects a global project
  root any more — `preview_metadata` / `preview_bytes` take theirs as an argument

## Crates

`archive-core/` is a workspace member: the engine behind the Archive page — the
extraction and compression queue, the nested expansion and rollback rules, the
six formats, the 7-Zip probe and child processes, the settings file under
`<data dir>/archive`, and the HKCU context-menu and open-with integration.
`src/lib.rs` sets `archive_core::paths::CONFIG_DIR`, manages one `ArchiveState`
and forwards single-instance argv to `archive_core::launch`. nest-unzip and
Zinnia were read for behaviour only; no code was copied. See
[../docs/features/ARCHIVE.md](../docs/features/ARCHIVE.md).

`space-preview-core/` is a workspace member: the engine behind the File Preview
page, the standalone preview window and the editors' preview tabs — file
inspection and ranged reads behind an in-memory path allowlist, text write-back
with `encoding_rs` and an etag compare-and-set, HTML resources, PowerPoint COM
conversion with a cached PDF, system file icons, `preview.json`, and the Windows
space agent (low-level keyboard hook, Shell COM selection, Everything). It is a
MIT port from [SpacePreview](https://github.com/likehao19/SpacePreview);
`space-preview-core/UPSTREAM.md` records what differs. See
[../docs/features/FILE_PREVIEW.md](../docs/features/FILE_PREVIEW.md).

`file-preview/` is the earlier workspace member: a byte reader over a project
root and a size cap, with `commands/file_preview.rs` as its thin Tauri layer.
The pages that used it now render the space-preview host instead; the crate and
its two commands stay until the old subsystem is removed.

`db-core/` is a workspace member: the database engine behind the databases page
and its data source windows, and behind the project page's database panel —
settings, pools, transactions, statement splitting, query history, catalog
introspection, table paging and row editing, DDL generation, execution plans, and
the workspace (query files, persisted tabs and row limits), with no Tauri state
of its own. `commands/db.rs` is a thin layer over it: it owns `DbState` (the
app-wide engine, one project-scoped engine per root, the workspace and the
cancellation map) and nothing else — an id prefixed `whp-` selects the project
engine for the caller's `root`, and the commands with no id take an optional
`scope`. Row edits are validated
in the engine, not only in the frontend — an update or delete on a table without
a primary key is refused there too. It is a GPL-compatible port from
[openidea](https://github.com/l0ng-ai/openidea); `db-core/UPSTREAM.md` records
what differs. See [../docs/features/DATABASE.md](../docs/features/DATABASE.md).

`argus-core/` and `argus-service/` are workspace members: the sampling and
process-control engine and the optional LocalSystem service behind the task
manager page. `src/lib.rs` sets `argus_core::paths::CONFIG_DIR` to
`<data dir>/argus` and manages one `ArgusState`; `src/argus/` owns the sampler
thread, the service bridge and the settings file, and `main.rs` dispatches the
service and helper modes before Tauri initialises. Both crates are adapted from
[Argus](https://github.com/Ray-lea/Argus) 0.3.4 (AGPL-3.0-or-later); their
`UPSTREAM.md` records and [../docs/features/TASK_MANAGER.md](../docs/features/TASK_MANAGER.md)
describe the port.

`moin-core/` is a workspace member: the HTTP/HTTPS download engine behind the
moin page — SQLite tasks, queue and resume state, category rules, built-in and
aria2 backends, settings, batched events and the extension-only loopback RPC.
`src/lib.rs` sets `moin_core::paths::CONFIG_DIR`, manages one `MoinState`, starts
the RPC listener after proxy setup and stops it on exit. The crate is adapted
from [moin](https://github.com/exxvius/moin) (MIT); `moin-core/UPSTREAM.md`
records what differs. See [../docs/features/MOIN.md](../docs/features/MOIN.md).

`one-mail-core/` is a workspace member: the mail engine behind the `/one-mail`
page — the SQLite store and migrations, provider presets and accounts,
IMAP/SMTP transport, MIME parsing, sync orchestration, conversation
aggregation, FTS5 search, compose and the outbox. `src/lib.rs` sets
`one_mail_core::paths::CONFIG_DIR` to `<data dir>/one-mail`, manages an
`OneMailState` (lazy pool plus the single sync lock) and shuts the pool down on
exit. The crate is adapted from
[OneMail](https://github.com/zhihui-hu/one-mail) (AGPL-3.0-only);
`one-mail-core/UPSTREAM.md` records what differs. See
[../docs/features/ONE_MAIL.md](../docs/features/ONE_MAIL.md).

`vault-core/` is a workspace member: the credential vault behind the standalone
`vault` window and the four module crates. It owns `vault.whv` (Argon2id,
XChaCha20-Poly1305,
authenticated header, atomic writes and `.bak` rotation), the process-wide
unlocked state and the optional Windows-keychain "remember this device" entry.
It has no Tauri dependency and no state of its own in the root crate: `lib.rs`
calls `vault_core::engine::init` in setup, and the server, mail, database and
FRP crates read secrets through its free functions. See
[../docs/features/VAULT.md](../docs/features/VAULT.md).

`backup-core/` is a workspace member: the encrypted backup engine behind the
standalone `backup` window. It owns the `.whz` container (Argon2id,
XChaCha20-Poly1305, authenticated header, 1 MiB AEAD chunks, DEFLATE per file),
the manifest, the module catalog and three tiers, the create pipeline with
SQLite `VACUUM INTO` snapshots and standard-tier scrubbing, the restore engine
(preflight, replacement, `.whbak` rotation, reverse rollback), the post-restore
path rewriting and the history/cleanup stores. It has no Tauri dependency: the
root crate resolves the paths, injects the Codeg stop hook and emits
`backup:*` events; `lib.rs` initializes it before any module and opens the
restore window when `pending-restore.json` exists. See
[../docs/features/BACKUP.md](../docs/features/BACKUP.md).

`commands/tray_apps.rs` reads Scoop's Start Menu shortcuts for the tray's
second-level apps menu and keeps `<data dir>/tray.json`. See
[../docs/features/TRAY_MENU.md](../docs/features/TRAY_MENU.md).

`plugins/` is the app's own tray — the native icon and, on Windows, its themed
right-click menu. Not to be confused with Tauri plugins (the `tauri-plugin-*`
crates), which are Rust dependencies.

## Windows

`tauri.conf.json` declares `main`, the hidden `tray-menu` popup and the hidden
`preview` window. The `about` and `settings` windows are created on demand by the
frontend (`createWindow()` in `src/lib/window.ts`), which is why they do not
appear there. Every label the frontend can create — including the `database-*`
data source windows and the `project-*` project windows — is listed in
`capabilities/default.json`.

`windows/installer-hooks.nsh` holds `NSIS_HOOK_PREUNINSTALL`: it removes every
`HKCU\Software\Classes` key the Archive integration writes, and a test compares it
key for key with `archive-core`'s key manifest.

`main` is declared `visible: false` on purpose: the window-state plugin cannot
restore the saved size and position until the event loop starts, which is after
the webview is built and the setup hook has run. A visible window would therefore
sit on screen at its config size for that whole stretch and then jump to the
restored geometry. `plugins/system_tray.rs` shows it in its `window_created`
hook instead — that plugin is registered after `window-state`, so the window's
first frame is already the restored one. Do not flip `visible` back to `true`.

`main` normally only hides on close, but its page can still destroy the window
it runs in. `show_or_create_main_window()` is the one entry point for bringing
it back: the tray's click and menu entries, the single-instance callback and the
tray popup's `show_main_window` command all go through it, rebuilding the window
from the same `create: false` record when it no longer exists. A window rebuilt
after startup always shows, even in a process launched from the login entry —
the user asked for it.

## Key Dependencies

| Crate                                           | Purpose                                                     |
| ----------------------------------------------- | ----------------------------------------------------------- |
| `tauri`                                         | Framework core (tray-icon feature)                          |
| `tauri-plugin-opener`                           | Open external links                                         |
| `tauri-plugin-dialog`                           | Folder picker for the data directory                        |
| `tauri-plugin-global-shortcut`                  | OS-level shortcuts                                          |
| `tauri-plugin-single-instance`                  | Focus the running window instead of starting a second copy  |
| `tauri-plugin-window-state`                     | Restore window geometry (`tray-menu` denied)                |
| `tauri-plugin-process` / `tauri-plugin-updater` | Update install and restart                                  |
| `portable-pty`                                  | The terminal's pseudo-console                               |
| `font-kit` / `fontdb`                           | Load a chosen family; enumerate the installed ones          |
| `reqwest`                                       | Update check and web font download                          |
| `serde` / `serde_json`                          | Serialization (`preserve_order` keeps `config.json` stable) |
| `tokio` / `futures-util`                        | The update download's runtime and stream combinators        |

`tauri-plugin-updater` is only registered in release builds; the updater commands
cover the download side, which both builds need.

## File Structure

```
src-tauri/
├── Cargo.toml              # Dependencies; [workspace] members = ["file-preview", "space-preview-core", "db-core", "moin-core", …]
├── build.rs                # ACL guard: COMMANDS vs capabilities/default.json
├── tauri.conf.json         # Windows, bundle, updater endpoint placeholders
├── tauri.dev.conf.json     # Dev-build identifier override
├── capabilities/
│   └── default.json        # Permissions, granted to the window labels listed there
├── permissions/
│   └── autogenerated/      # One allow-<command>.toml per command
├── file-preview/           # Workspace crate: the earlier preview byte reader
├── space-preview-core/     # Workspace crate: preview I/O, encodings, presentations, icons, space agent
├── db-core/                # Workspace crate: the database engine (settings, pools, history, workspace, plans)
├── backup-core/            # Workspace crate: .whz container, catalog, create, restore, rewrite, history and cleanup
├── archive-core/           # Workspace crate: extraction/compression queue, formats, 7-Zip probe and Explorer integration
├── moin-core/              # Workspace crate: HTTP downloads, queue, categories, aria2 and extension RPC
├── one-mail-core/          # Workspace crate: mail accounts, IMAP/SMTP, MIME, conversations, compose and outbox
├── icons/
└── src/
    ├── main.rs             # Entry point
    ├── lib.rs              # Plugins, setup hook, all_commands!
    ├── invoke.rs           # The handler list
    ├── commands/           # One module per command domain + fs_guard.rs
    ├── config/             # config.json, the data-directory pointer, config::dir()
    ├── projects/           # projects.json: the recent list and the active project
    ├── fonts/              # Installed font enumeration
    ├── plugins/            # The app's tray: system_tray, tray_popup (Windows)
    └── theme/              # Theme preset web fonts
```

## Code Quality

- Follow Rust naming conventions
- **Comments, console logs and error strings MUST be in English only**
- User-facing messages the frontend renders are returned as English strings and
  translated in the frontend; do not return localized text from Rust
