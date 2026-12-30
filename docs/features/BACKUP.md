# Backup & restore

The feature creates one encrypted `.whz` archive of the app's data — or of one
project's database workspace — and restores it on the same machine or another
one. It is a standalone window at **`/backup-window`** with the Tauri label
`backup`, opened from **Settings → Data → Open backup**. The settings page
creates the window on demand; a restore boot lets the backend open the same
window before any module starts.

The engine is a workspace crate, `src-tauri/backup-core`, with no Tauri
dependency. The root crate owns `commands/backup/`: it resolves the data
directories and the Scoop roots, stops Codeg's server before its database is
snapshotted, and emits progress. The feature is original to WingHarness and has
no upstream project.

## Window and tabs

The window has three tabs; only the selected one is mounted, so its event
listeners exist only while it is visible.

| Tab         | What it does                                                                  |
| ----------- | ----------------------------------------------------------------------------- |
| **Back up** | Choose a tier and individual items, enter the password and output path, start |
| **Restore** | Pick an `.whz`, inspect it, schedule the restore and restart the app          |
| **Project** | Back up one project's `.wh/db` workspace and restore it in place              |

A cleanup menu sits below the tabs. Only one task (create or restore) may run
at a time: the tab strip is frozen while a create runs, and closing the window
is refused while either task runs. A page that remounts mid-task reads
`backup_status` to adopt the running task instead of showing an idle form.

In restore mode the tabs are replaced by the restore page alone: the app booted
with a pending archive and no other feature may initialize.

## The `.whz` archive

One file, no plaintext zip inside:

```text
header
  magic "WHBAK1\0" (7 bytes), format_version u16le = 1, kdf_id u8 = 1
  argon2id m_cost_kib u32le, t_cost u32le, p_cost u32le, salt_len u8, salt
  verifier_nonce [24], verifier_ct_len u32le, verifier_ct
  manifest_nonce [24], manifest_ct_len u64le
encrypted manifest (JSON)
encrypted payload chunks
```

- **Key derivation**: Argon2id v19, 64 MiB, 3 iterations, 4 lanes, 32-byte salt
  and a 32-byte key. The password only exists while the key is derived.
- **Encryption**: XChaCha20-Poly1305. The verifier is a fixed plaintext
  (`whbackup-verifier`); a password that reproduces it unlocks the archive. A
  failure there is reported as `wrong-password`, a later failure as `corrupt`.
- **Manifest**: encrypted JSON carrying the archive format, the app version and
  real identifier, creation time, tier, scope (`app` or `project`), the source
  directories, totals and one entry per item. Each file records its package
  path, size, SHA-256, compression, compressed size, chunk count and a 16-byte
  nonce prefix.
- **Payload**: every file is split into 1 MiB plaintext chunks. Each chunk's
  nonce is the file's random 16-byte prefix plus the 8-byte chunk index, and
  its AAD binds the header prefix, `"chunk"`, the item id, the file path and
  the chunk index. Files can therefore be read in any order after a seek.
- **Compression**: per-file DEFLATE when it makes the file smaller, skipped for
  already-compressed extensions (`7z`, `zip`, `png`, `jpg`, `pdf`, `mp4`,
  `exe`, `dll`, …) and for files above 256 MiB.
- **Limits**: 100,000 files, 8 GiB per file, 32 GiB in total, a 64 MiB manifest
  and 1024-byte manifest paths. Both the plan and the reader enforce them.
- **Writing**: the archive is staged as a sibling `.whz.part` and renamed into
  place only after the payload is written and synced. A cancelled or failed
  create removes the part file and the scratch directory.

`backup_verify` reads the plaintext header without a password. With a password
it also decrypts and returns the manifest.

The archive never contains `data-dir.txt`, `.window-state.json`, SQLite
`-wal`/`-shm` sidecars or empty directories. A restore rejects an archive that
carries the first three.

## Tiers and items

| Tier         | Preset                                                                          |
| ------------ | ------------------------------------------------------------------------------- |
| **Light**    | Settings and UI preferences only                                                |
| **Standard** | Default. User data including private content, but no credentials                |
| **Full**     | Adds every credential item, after a typed confirmation. Scoop persist stays off |

The catalog has 49 packable items in seven groups, plus 25 external/system
records that are written to the manifest but never packed.

| Group        | Covers                                                                                                                  |
| ------------ | ----------------------------------------------------------------------------------------------------------------------- |
| `core`       | `config.json`, projects list, sidebar, icons, tray, plugins, browser (bookmarks and local apps), preview, system tools, Markdown settings and file registration preference, terminal appearance and profiles, archive preferences, keyboard statistics settings, UI preferences |
| `content`    | Notes, mail database and settings, moin database/settings/categories, Claude history, Markdown recent and session files, keyboard statistics |
| `workspace`  | Databases workspace, Git (including project icons and hidden-icon preferences), Subversion and API client stores                                                              |
| `dev`        | mise configuration, Scoop inventory, Scoop persist, plugin persist, Scoop config                                        |
| `connection` | Server profiles, SSH host keys, FRP profiles, manual port forwarding rules, AI terminal rules                          |
| `platform`   | Task manager, Clash, Clash profiles, Codeg                                                                              |
| `ai`         | CCS providers, MCP Hub, AI config sync, vault file                                                                      |

Items are selectable individually within a tier. Required items (the mail and
moin databases, config, the vault file) cannot be deselected. The plan scans
each item for its size and file count and warns about missing sources, empty
directories, more than 100,000 files or a file above 8 GiB.

### Standard-tier scrubbing

The standard archive scrubs credentials before the bytes enter the package:

- `config.json`: proxy URL user info (`user:password@`) is removed.
- API client files: every `auth` object is replaced with `kind: "none"` and its
  secret fields cleared; environment and request variables have their values
  emptied; sensitive headers, params and body rows are cleared; JSON body text
  and response examples have sensitive keys emptied; URL userinfo is stripped
  and sensitive query values are blanked.
- moin settings: the RPC token is cleared; the moin SQLite snapshot clears the `tasks.headers` column.
- `terminal/terminal.json`: light and standard keep the executable but omit all
  command arguments, which can contain credentials. Choose full to preserve
  complete command lines, including arguments required by developer shells.

Malformed terminal settings stop a non-full backup rather than leaking an
unparsed command. Other unparseable files keep their original bytes.

### SQLite snapshots

The mail, moin, CCS and Codeg databases are copied through `VACUUM INTO`, not
file-by-file, so the package holds a consistent database without WAL sidecars.
Codeg's server is stopped before its snapshot through a hook in the root
command layer; the rest uses a busy timeout. The source databases are never
modified. A module with only settings and no database still backs up its
settings. A database that appears or disappears during collection requires a
new backup rather than a raw copy of a live database.

## Creating a backup

1. `backup_plan` builds the tier's item list and scans sizes. It never asks for
   the password.
2. The page collects the selection, the password (at least 12 characters,
   entered twice) and the output path. The full tier additionally requires
   ticking that credentials are included and typing `INCLUDE`.
3. `backup_create` validates the input, creates `<data dir>/backup/tmp/<uuid>`,
   pauses the keyboard statistics flusher, holds the agent-sync engine lock
   until the create finishes and emits `backup:quiesce`; the notes page flushes
   and pauses its reconciliation for one second.
4. Each item is collected: plain files and directories, SQLite snapshots,
   standard-tier scrubbing, and generated items (the UI settings and the Scoop
   inventory).
5. The container scans every file once to hash it and choose compression, then
   writes the manifest and the payload in a second pass. Both passes feed
   DEFLATE the same blocks so the compressed lengths agree. A real change to
   the source still fails the create instead of producing a mismatched archive.
6. The `.whz` is renamed into place, an entry is appended to the history, the
   scratch directory is removed, and `backup:resume` and `backup:done` are
   emitted.

Progress travels as `backup:progress`, at most four times a second plus item
boundaries; `backup_status` keeps the latest snapshot for a page that remounts.
Cancelling removes the part file and the scratch directory and records a
`cancelled` history entry. A failure emits `backup:failed` with an error code
and message. For I/O failures, the application and project backup forms also
show the technical message and the affected path when available.

The history lives at `<data dir>/backup/history.json`: at most 50 entries,
newest first, with the archive path, creation time, tier, size and status. It
never stores a password, a manifest or the list of packed files.

## Scheduled restore and restore mode

A restore replaces the data directory underneath every module, so it runs
before any module initializes:

1. In normal mode the page opens the archive, verifies the password and calls
   `backup_schedule_restore`. That writes `pending-restore.json` with the
   archive path, the scheduling time and the data directory — never the
   password — and the page restarts the app.
2. On the next boot, the setup hook calls `config::init`, then
   `backup_core::init`, then `startup::initialize`. A pending marker switches
   the process to restore mode: the `tray-menu` and `preview` windows are
   destroyed, the `main` window is not created, no other module initializes,
   and the `backup` window is created at `/backup-window?mode=restore`.
3. The restore page reads `backup_restore_status`, asks for the password and
   runs the preflight.

Cancelling before the apply removes the marker; the page restarts into normal
mode. A corrupt marker is moved aside and the app starts normally instead of
locking the user out.

## Preflight

The dry run opens the archive and validates everything before writing:

- The header, the verifier (wrong password) and the encrypted manifest
  (corruption).
- The archive format version and the vault file version inside a full package.
- The app identifier: an archive from a different identifier is refused, so a
  dev build cannot restore into a release install.
- The app version: a newer archive is refused, an older one gets a warning.
- Manifest limits and every path: absolute paths, drive letters, UNC paths,
  `..`, NUL, reserved Windows device names and trailing dots or spaces are
  rejected. Targets must stay under their scope root and may not pass through
  a reparse point.
- SQLite sidecars, `data-dir.txt` and `.window-state.json` are refused if an
  archive somehow carries them.
- Per item: the resolved target, whether a conflict exists and how large the
  replacement is.
- Free space per target volume, with a 20% margin.
- A warning when the archive was made for a different data directory.

The report lists each item as create, replace or skip, the conflicts, the space
required and free, and the external actions. Nothing is written.

## Applying a restore

The user selects the items to replace and confirms. The restore:

- replaces every selected target — it never merges; the `merge` action is
  reserved and unused;
- renames an existing target to `<name>.whbak-<yyyyMMdd-HHmmss>` first, adding
  `-1`, `-2`, … when the name is taken;
- replaces directory items as a whole and per-file items file by file, leaving
  unlisted files in place;
- moves a SQLite database together with its `-wal` and `-shm` sidecars;
- writes each new file to a sibling `.tmp`, syncs it, then renames it;
- verifies each file's SHA-256 while decrypting.

A failure anywhere rolls the recorded steps back in reverse order: new files
are removed and every `.whbak` copy is renamed back. The pending marker stays,
so the user can retry or restart into normal mode. A successful apply clears
the marker and writes `restore-report.json` with the applied and skipped items,
the `.whbak` paths, the external actions and the rewrite notes.

Cancelling is cooperative: the apply stops at the next item or chunk boundary
and then rolls back.

## Path rewriting and credential flags

Machine-bound values are rewritten after the files are in place and before the
report is written, so the next normal boot starts with valid paths:

| Item             | Change                                                                                              |
| ---------------- | --------------------------------------------------------------------------------------------------- |
| `core.config`    | Codeg paths reset; CCS config dirs cleared; proxy user info stripped; loopback proxy becomes system |
| `core.projects`  | Recent and active project paths rewritten to the new home; missing roots dropped; active falls back |
| `workspace.db`   | Project database folders recomputed from the new root (`<slug>-<fnv1a32>`); `data-sources.toml` file paths rewritten and missing TLS files cleared |
| Git stores       | Worktree paths, tabs, shortcuts, clone root and SSH key path rewritten and filtered; Git AI CLI paths rewritten and missing agents dropped |
| `core.archive`   | 7-Zip tool path and extract folder rewritten; missing targets cleared                                |
| `core.browser`   | Local app paths rewritten; working folders kept only when they exist                                |
| `core.terminal`  | Program, icon and working directory paths remapped; missing absolute working directories cleared; environment references preserved |
| `core.fileAssociation` | Restores the Markdown registration preference, not Windows default apps. Enabled registrations are refreshed at normal startup. |
| Project icons | Both `entries` keys and `suppressed` paths in `.git-repo/project-icons.json` remapped |
| SVN stores       | `svnPath` cleared; recent workspaces and stashes rewritten; missing paths filtered                  |
| Markdown stores  | Recent files and session tabs filtered to files that exist                                          |
| mise             | `scan_dirs.json` rewritten and filtered                                                             |
| moin             | Save and incomplete dirs rewritten; download dir and aria2 path cleared; RPC token cleared          |
| API client       | Credentials scrubbed outside the full tier; local `filePaths` rewritten and missing files removed   |
| `conn.servers`   | Local SFTP pane folder rewritten; missing folders cleared                                            |
| `conn.frp`       | Runtime paths rewritten; token flags cleared when the vault file is not restored                     |
| `ai.agentSync`   | Local JSON paths rewritten; missing project roots unbound; git worktree pointers and local URLs rewritten |
| Credential flags | Server and FRP secrets marked absent when the vault file is not restored; Git accounts unverified   |
| Task manager     | Background monitoring turned off                                                                    |
| Clash            | Left unchanged; a note warns about controller port conflicts                                        |

A document that fails to parse is left untouched and gets an English note.
Rewriting never invents a path: an entry whose target no longer exists is
dropped or reset.

## External checklist and UI settings

The 25 external/system records are never executed. They appear in the restore
report as a checklist with their action (`rebuild`, `reinstall`, `relogin`,
`skip`) and an English note:

Windows credential-manager and SSH entries, the task manager service and its
startup entries, Scoop links and installed apps, the system proxy, mise installs,
the CCS external projection, browser extensions, login startup entries, the
Codeg server, the FRP runtime, vault unlock, the data-directory pointer, window
state, the WebView2 profile, browser profiles, task manager history, machine
state, Claude sessions, MCP tokens, logs and runtime caches.

The Scoop inventory is rebuilt as commands instead of a copied install tree:
`scoop bucket add <name> <remote>`, `scoop install [-g] <app>` and
`scoop hold [-g] <app>`, with quoting for names that contain spaces.

UI settings travel as a generated item. On restore the backend writes
`<data dir>/backup/restored-ui-settings.json`; the frontend takes it once
through `backup_take_ui_settings`, writes only the whitelisted
`localStorage` keys, and the backend deletes the file. A second start finds
nothing. The whitelist is `tauri-ui-theme`, `tauri-ui-theme-preset`,
`i18nextLng`, `global-shortcut-show-main`, `editor-prefs`,
`scoop-page-prefs`, `moin.sort`, `claude-chat-model` and `claude-chat-permission`.
Old archives with `local-terminal-prefs` migrate the appearance directly to
`terminal/terminal.json` without replacing profiles or writing the retired key.

## Project database workspace

The Project tab backs up one project's `<project root>/.wh/db` directory and
nothing else: no source files, no query files outside that workspace, and no
database passwords (those live in the data directory and are covered by the app
archive).

A project archive records the project root in its manifest. The frozen restore
contract restores it to that recorded root, which must still exist; it cannot
be pointed at a different project. An app-level archive contains the project
list but not any project's database workspace.

## History and cleanup

The history list offers verify, restore and forget. Forgetting one entry
removes only that entry; the cleanup menu's history sweep removes the whole
list. The cleanup menu offers:

| Entry       | Deletes                                                                                           |
| ----------- | ------------------------------------------------------------------------------------------------- |
| Pre-restore | The `.whbak-*` paths still present in the last restore report; other paths are reported as failed |
| Scratch     | Everything below `<data dir>/backup/tmp` while keeping the directory                              |
| History     | Every history entry, keeping `history.json`                                                       |
| All         | All three                                                                                         |

Deleting is best effort and per path: a locked file lands in the failure list
without stopping the sweep. Backups themselves are never deleted. The startup
hook sweeps scratch directories older than 24 hours. Cleanup is refused while
a create or restore is running.

## Limits and caveats

- **The password is the only key.** Without it the archive cannot be recovered;
  there is no recovery key, hint or key escrow.
- **`.whbak` copies are plaintext.** They stay next to the restored targets
  until the user deletes them; review the restore before running the pre-restore
  cleanup.
- **External state is not replayed.** Registry entries, services, keychain
  items, Scoop apps, PATH, the system proxy, browser extensions, startup items
  and scheduled tasks are listed, not restored.
- **No Claude sessions.** `~/.claude/projects/**` and other external CLI
  projections are not packed; switch providers again after a restore.
- **Empty directories are not stored**, and reparse points plus known install
  trees are skipped: Scoop apps, cache and shims, the Codeg server and its
  binaries and browser profiles, mise installs, runtimes, logs and caches. The
  AI config sync scan indexes and reports are not packed; browser profiles,
  task manager history and autostart registration state are not restored.
- **No cloud, schedule, incremental or deduplicated backups**, and no merge
  restore. One archive is one full copy.
- **A project archive restores only to its recorded project root.**
- **Only the ten whitelisted UI setting keys are restored.**
- **Concurrent writes.** A file that changes while the archive is being written
  fails the hash check; close or pause the writing app and retry.

## Troubleshooting

| Symptom                               | Likely cause                                               | What to do                                                  |
| ------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------- |
| `wrong-password`                      | Wrong password or damaged verifier                         | Re-enter the password; a damaged archive cannot be repaired |
| `unsupported-version`                 | Newer archive or vault format                              | Update the app; never downgrade                             |
| Identifier mismatch                   | Dev and release builds, or another product                 | Use an archive made by the same build                       |
| `no-space`                            | The required 120% does not fit                             | Free space on the target volume or restore fewer items      |
| `unsafe-path`                         | Absolute, escape or reparse-point target                   | The archive is not trustworthy; do not restore it           |
| `unsafe-sqlite-sidecar`               | Sidecars or pointer files inside the archive               | The archive was not made by this app; do not restore it     |
| The restore window does not appear    | No pending marker, or a corrupt marker was moved aside     | Schedule the restore again from normal mode                 |
| The restored app asks to unlock vault | The vault file was restored but its keychain entry was not | Enter the vault password once                               |
| Cleanup says a task is running        | A create or restore is active                              | Cancel the task before cleaning                             |
| The backup stops on a source file     | The file changed between the two scans                     | Close the writing app and retry                             |

## Tauri surface

Thirteen commands, registered in the four command lists and granted to the
`backup` window:

| Command                   | Purpose                                                        |
| ------------------------- | -------------------------------------------------------------- |
| `backup_plan`             | Build a tier or project plan with sizes                        |
| `backup_create`           | Run a create to completion and return its history entry        |
| `backup_cancel`           | Ask the running create to stop                                 |
| `backup_status`           | Read the current task snapshot                                 |
| `backup_history`          | List the recent backups                                        |
| `backup_verify`           | Read the header, and the manifest when a password is supplied  |
| `backup_schedule_restore` | Write the pending-restore marker                               |
| `backup_restore_status`   | Report restore mode and the pending archive                    |
| `backup_preflight`        | Run the dry-run report                                         |
| `backup_apply`            | Replace the selected items and write the report                |
| `backup_cancel_restore`   | Cancel the restore or clear the pending marker                 |
| `backup_cleanup`          | Remove `.whbak` copies, scratch directories or history entries |
| `backup_take_ui_settings` | Take the restored UI settings once and delete the file         |

Events: `backup:progress`, `backup:done`, `backup:failed`, `backup:quiesce` and
`backup:resume`. The notes page listens to the last two to flush and pause its
reconciliation while its directory is copied.
