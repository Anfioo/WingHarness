# Archive

The **归档** (Archive) page extracts and compresses archives on this machine. It
is one page in the main window, and a double-clicked archive opens its own
standalone progress window. A fresh layout places the page in the sidebar under
**工作台** (Workbench). It drives the local 7-Zip binary; it never bundles,
downloads or replaces one.

The engine is [`src-tauri/archive-core`](../../src-tauri/archive-core) (crate
`archive-core`, library `archive_core`). nest-unzip (no licence) and Zinnia
(MPL-2.0) were read for behaviour and registry layout only; no code was copied.
Both are listed as reference-only in
[UPSTREAM_PROJECTS.md](../UPSTREAM_PROJECTS.md) and add no notice to
`THIRD_PARTY_NOTICES.md`.

## Routes and files

| Route | Renders |
| --- | --- |
| `/archive` | The page: toolbar, drop zone, task list, console and compression dialog |
| `/archive-progress` | The standalone progress window of one double-clicked archive |

| Path | Responsibility |
| --- | --- |
| `src/pages/archive/index.tsx` | Page shell; assembles the toolbar, the drop zone, the task list and console, and the compression dialog |
| `src/pages/archive/progress-window.tsx` | The standalone progress window: two progress bars, time estimate, current file, password prompt, quick toggles and the miscellaneous settings menu |
| `src-tauri/src/archive_window.rs` | Builds one `archive-progress-<taskId>` window per task on the main thread and restores windows hidden to the tray |
| `src/windows/settings/archive-section.tsx` | The archive partition of the Settings window; renders the same settings form |
| `src/components/archive/` | `add-toolbar`, `drop-zone`, `task-list`, `task-card`, `console-panel`, `settings-panel`, `compress-dialog`, `integration-section` |
| `src/hooks/use-archive-tasks.ts` | Module-level task store: snapshot, the three event subscriptions, launch drain and the task actions |
| `src/hooks/use-archive-settings.ts` | Settings, tool status and integration state; a save reads the persisted document before merging so a stale snapshot cannot overwrite a newer value |
| `src/hooks/use-archive-ui.ts` | Module-level UI state for the compression dialog and the console |
| `src/commands/services/archive/` | Typed wrappers over the seventeen `archive_*` commands and their DTOs |
| `src/i18n/locales/<code>/archive.json` | The `archive.*` namespace for every shipped language, key-for-key identical |
| `src-tauri/archive-core/src/` | `detect`, `store`, `queue`, `extract`, `compress`, `formats`, `targets`, `launch`, `integration`, `proc`, `trash` |
| `src-tauri/resources/archive-icons/` | One `.ico` per archive format, bundled into the installer for the Explorer file icons |
| `src-tauri/windows/installer-hooks.nsh` | `NSIS_HOOK_PREUNINSTALL`: removes every HKCU key the integration writes |

`/archive` is the main-window page and has no window record. `/archive-progress`
is a standalone route with no `tauri.conf.json` record: the root crate builds
its window on demand with the label `archive-progress-<taskId>`, which the
capability grants through `archive-progress-*`. The sidebar group is the
existing `workspace`.

## Page structure

```
/archive
├── header        (AppShell: title and subtitle)
├── toolbar       Add files / Add folder / Compress / Start / Cancel all / Settings, plus the 7-Zip badge
├── drop zone     whole-page drop target, wraps the list and the console
│   ├── task list  empty state, batch actions, one card per task
│   └── console    the selected task's log ring, collapsed to a header
└── compression dialog
```

- **Toolbar** — adding archives only queues extraction; nothing touches disk
  until a task starts. **Start** starts the selected pending task when that one
  is startable, otherwise every pending task that is not waiting for a password.
  **Cancel all** cancels every running task. Adding is disabled while a task
  runs, and **Start/Compress** explain why they are disabled when 7-Zip is
  missing (`archive.errors.tool-missing`) or too old
  (`archive.errors.tool-unavailable`).
- **Drop zone** — a whole-page target. Dropped or picked archives become
  extraction tasks; other files and folders open the compression dialog
  prefilled with them.
- **Task list** — insertion order, plain (not virtualised). The empty state
  holds the drop hint and an **Add files** button. Batch actions are Start,
  Cancel all and Clear finished; there is no per-row multi-selection. A card
  shows kind, status, progress, nesting depth, destination (extraction only,
  editable while pending), a **View logs** action that selects the task and
  opens the console, **Open destination** when it succeeded, and a password
  field when the engine reported `needsPassword`. Remove and Clear finished ask
  for confirmation; neither touches the files.
- **Console** — the selected task's last 500 lines, followed while scrolled to
  the bottom. **Clear** hides lines locally from the highest sequence number
  already shown; the engine's ring is untouched, so the next line still appears.
- **Settings** — the archive partition of the system Settings window, opened by
  the toolbar's gear or from the Settings sidebar. It holds 7-Zip path (empty
  means auto-detect), **Detect again**, double-click mode, the default
  `extract-to` directory, nested extraction, single-subfolder flatten,
  concurrency, compression level, threads, the five progress-window options,
  and the Explorer integration switch. A failed integration toggle rolls the
  switch back and shows the error.
- **Compression dialog** — source list with its own Add files / Add folder,
  format, level, threads, optional password with confirmation, and output path.
  The dialog validates locally (compound suffix, output suffix, stream input
  count, password support) and the engine validates again.

## Progress window

A double-clicked archive opens one frameless standalone window per task; the
main window stays in the tray. The window reads `?task=<id>&prompt=<0|1>` and
subscribes to `archive:task` for its own task.

- **Bars** — the top bar is the task's overall progress (`progress`, weighted
  across nested layers); the bottom bar is the current layer's progress
  (`currentProgress`, 0–100 per layer). Each shows its percentage and
  `elapsed / estimated total`; the remaining time is estimated from elapsed
  time and the overall progress.
- **Current file** — 7-Zip's `-bb1` stdout file names land in `currentFile`;
  the line below the bars shows it, falling back to the task label.
- **Status area** — pending, running, succeeded, cancelled or failed; a failed
  task shows the translated error code. An encrypted archive shows the password
  field with **Unlock**.
- **Left controls** — open the archive location (reveals the source file in
  Explorer), open the destination folder, toggle **Open destination after
  extraction** and **Keep this window open after extraction**, and the
  miscellaneous menu: **Minimize to system tray**, **Low priority** and
  **Delete archive after extraction**. Every toggle writes the matching field
  in `archive/settings.json` immediately.
- **Close** — closing while the task is pending or running cancels the task and
  closes the window. On success the window opens the destination when
  `openAfterExtract` is set and destroys itself after 600 ms unless
  `keepWindowOpen` is set. A failed or cancelled task stays open.
- **Minimize to tray** — with `minimizeToTray` on, the minimize button hides the
  window instead of minimizing it; a left click on the tray icon (or the tray's
  Show item) restores hidden progress windows together with the main window.
- **`extract-to` prompt** — the window asks for the destination folder itself,
  writes it back to `extractToDirectory`, sets the task destination and starts
  the task; cancelling the picker leaves a **Start** button on the pending task.
- **`enqueue` mode** — an `Open` launch with `doubleClickMode = enqueue` opens
  no window and shows the main window on the archive page as before.

## Task queue

```
pending ──start──> running ──> succeeded
   │                  ├──────> failed    (retryable after a password failure)
   └──cancel────────> cancelled <────────┘
```

- **Concurrency** — a semaphore holds `concurrency` slots, clamped to 1–4,
  default 2. A `start` call only launches `pending` tasks; the rest wait for a
  slot in insertion order.
- **Retry** — `failed` is final except after a password failure
  (`password-required` or `wrong-password`): `needsPassword` is set, the card
  shows the password field, and **Unlock** stores the password and starts the
  task again. A retry extracts with collision `Skip` instead of renaming, so
  files an earlier attempt already produced are not renamed a second time.
- **Password lifetime** — a password lives in the task's memory only. It is
  never written to `settings.json`, never logged, and cleared when the task
  ends.
- **Log ring** — at most 500 lines per task; the oldest is dropped. Task events
  coalesce per task on a 50 ms window (a terminal state is emitted
  immediately), and the queue never holds its lock while a child runs, scans
  files or emits an event.
- **Events** — every task change emits the whole `ArchiveTaskView` on
  `archive:task`; a new line emits `archive:log`. The page keeps a snapshot plus
  these events; it does not poll. A launch emits `archive:launch`, and
  `archive_launch_drain` returns requests that fired before the page mounted.
- **Shutdown** — the queue owns the 7-Zip children and the worker threads; they
  are cancelled when the app exits.

## Extraction

A task extracts its own archive first, then optionally expands nested archives.

- **Targets**
  - `sibling` — a folder beside the archive named after its stem. The longest
    known suffix is stripped (`foo.tar.gz` → `foo`); a hidden or unusable stem
    (`.zip`, `.hidden.zip`, no known suffix) falls back to `extracted`. An
    existing folder gets the ` (1)`, ` (2)` … suffix.
  - `in-place` — the archive's own folder. Existing files are renamed with
    `-aou` unless the request asked to overwrite.
  - `custom` — one explicit absolute folder for a single archive. Existing
    files are renamed, not overwritten.
- **Source deletion** — `deleteAfterExtract` moves the top-level source archive
  to the recycle bin after a successful extraction (nested archives are already
  recycled); a failure is logged as `io` and never changes the task result.
- **Priority** — `lowPriority` starts every 7-Zip child with
  `BELOW_NORMAL_PRIORITY_CLASS` on Windows; other platforms ignore it. The
  setting is captured when the task is enqueued.
- **Collision policy**

  | Target | Destination existed? | Policy |
  | --- | --- | --- |
  | Sibling | either | overwrite |
  | In-place | — | rename (`-aou`), or overwrite when requested |
  | Custom | no | overwrite |
  | Custom | yes | rename (`-aou`) |
  | any retry | — | skip (`-aos`) |

- **Nested expansion** — on by default. After the first layer, every folder
  under the destination is scanned and grouped by parent:
  - a folder with exactly one archive is expanded in place, and that archive is
    moved to the recycle bin afterwards;
  - a folder with two or more archives is skipped as a whole and logged — an
    unrelated package is never unpacked in an arbitrary order;
  - the scan stops at 20 layers (counting the first extraction as layer 1);
  - the task's own archive is never treated as its own nested package, even for
    an in-place target.
- **Single-subfolder flatten** — off by default. When on, a destination that
  holds exactly one entry and that entry is a directory has its children moved
  up one level with `fs::rename`; the emptied folder is removed with
  `fs::remove_dir`, which cannot delete recursively. A cross-device rename is
  reported as `io` rather than copied and deleted.
- **Cancellation** — cancelling sets the task's flag and kills the child; the
  task ends `cancelled`.

### Rollback

Deleting only ever goes through the recycle bin (`trash`), never
`fs::remove_dir_all`.

- An extraction may roll back **only a destination this run created**, and only
  before nested layers (depth ≤ 1). The destination is moved to the recycle bin
  on a failure or a cancellation.
- An in-place target, a `custom` destination that already existed, a nested
  failure (depth > 1) and a password failure keep whatever was written; the task
  reports the error and the half-finished output stays in place.
- A cancelled compression moves the unfinished output archive to the recycle
  bin.
- Nothing else is deleted: extraction and compression remove no existing file
  outside the rules above, except the source archive recycled on a successful
  extraction when `deleteAfterExtract` is on.

## Compression

Six formats: `7z`, `zip`, `tar`, `gz`, `bz2`, `xz`. GZ, BZ2 and XZ are single
streams; TAR packs several inputs; 7Z and ZIP are full archives.

- **Inputs** — at least one, absolute and existing. A stream format accepts
  exactly one input. A compound output suffix (`.tar.gz`, `.tgz`, `.tar.bz2`,
  `.tbz2`, `.tar.xz`, `.txz`) is refused — create the TAR first, then compress
  that file.
- **Password** — only 7Z and ZIP accept one; every other format rejects it. An
  empty string counts as no password. ZIP is encrypted with AES-256
  (`-mem=AES256`), 7Z with its default AES. The password is never persisted or
  logged.
- **Level and threads** — level 1–9 (default 5) and threads 1–256 (default one
  per CPU core). Out-of-range values are clamped, so a stale file still runs.
- **Output** — an explicit path, or else `<first input's folder>/<stem>.<suffix>`
  for one input and `archive.<suffix>` for several. A relative explicit output
  is resolved against the working directory below. An existing output gets the
  ` (1)` suffix.
- **Working directory** — the common ancestor of every input, always strictly
  above each one. The child runs there and receives relative input paths, so the
  archive does not store absolute drive paths. An input on another drive stays
  absolute because no relative form exists.

## 7-Zip detection

The probe is read-only and runs in this order:

1. the configured path (a full executable, a folder containing `7z.exe`, or a
   bare command name);
2. `PATH` (the `which` crate);
3. `HKLM\SOFTWARE\7-Zip`, `HKLM\SOFTWARE\WOW6432Node\7-Zip`,
   `HKCU\SOFTWARE\7-Zip`;
4. the common install folders.

Version comes from the `7-Zip <version>` line of `7z i`; the minimum accepted is
18.00. A missing or too-old binary is still a successful probe that reports
`minimumOk: false`, so the page can explain the problem; only starting a task
turns it into `tool-missing` or `tool-unavailable`.

## Explorer integration

All keys are written to `HKCU` only, so no administrator rights are needed.
`<exe>` is the running application's `current_exe()`.

| Menu item | Verb key | Attached to | Command |
| --- | --- | --- | --- |
| Compress to ZIP | `WingHarness.CompressZip` | `*`, `Directory`, `Directory\Background` | `--archive-compress-zip "%1"` (`"%V"` on a background) |
| Compress to 7Z | `WingHarness.Compress7z` | same | `--archive-compress-7z "%1"` (`"%V"` on a background) |
| Add to compress queue | `WingHarness.EnqueueCompress` | same | `--archive-enqueue-compress "%1"` (`"%V"` on a background) |
| Extract here | `WingHarness.ExtractHere` | `SystemFileAssociations\.<ext>` | `--archive-extract-here "%1"` |
| Add to extract queue | `WingHarness.EnqueueExtract` | `SystemFileAssociations\.<ext>` | `--archive-enqueue-extract "%1"` |

The eight extensions are `zip`, `7z`, `rar`, `tar`, `gz`, `tgz`, `bz2`, `xz`.
The three compress verbs are **not** repeated under `SystemFileAssociations`, so
an archive shows five entries and every other file three. Each verb carries
`MUIVerb` (English; the menu does not follow the app language), `Icon` pointing
at the executable, `MultiSelectModel=Player`, and a `Position` that fixes the
order: CompressZip 10, Compress7z 11, ExtractHere 12, EnqueueCompress 13,
EnqueueExtract 14.

`ExtractHere` writes into the archive's own folder and passes `-aou`, so a
same-name file is renamed (`name_1.ext`) instead of overwritten or skipped.

File association (Open with):

- `HKCU\Software\Classes\WingHarness.Archive` — the fallback ProgID: default
  value `WingHarness Archive`, `DefaultIcon` `"<exe>",0`, `shell\open\command`
  `"<exe>" "%1"`. The status check reads this key.
- One ProgID per extension, `HKCU\Software\Classes\WingHarness.Archive.<ext>` —
  default value `WingHarness Archive`, `DefaultIcon` pointing at that format's
  own icon, `shell\open\command` `"<exe>" "%1"`. The eight `.ico` files live in
  `src-tauri/resources/archive-icons/` and are bundled under
  `$RESOURCES/resources/archive-icons/`; the manifest resolves that folder from
  the executable's own directory, never a hard-coded drive. A build without the
  resources (a dev build, or an incomplete install) falls back to `"<exe>",0`.
- For each of the eight extensions, the value `WingHarness.Archive.<ext>` under
  `.<ext>\OpenWithProgids` (an empty `REG_SZ`). Enabling also removes the shared
  `WingHarness.Archive` value an older release wrote there, so the "Open with"
  list does not show the app twice. The switch alone never writes
  `.<ext>\DefaultIcon` or a default value on `.<ext>`; the associate action
  below does.
- `HKCU\Software\Classes\Applications\wingharness.exe` — `FriendlyAppName`,
  `DefaultIcon`, `shell\open\command`, and a `SupportedTypes\.<ext>` entry for
  each extension, so the Open-with list shows the app name stably.

`UserChoice` is never written: the default application stays the user's choice,
and the page only opens Windows' *Default apps* settings.

**Associate archive files** — the button in the integration section turns the
integration on, then writes two things for every extension: the `.<ext>` default
ProgID (the per-user default handler) and `.<ext>\DefaultIcon` pointing at that
format's icon. The icon is what makes Explorer show the per-format picture even
when Windows has not been told a default application; on an extension whose
`UserChoice` names another app, that app's icon still wins. The previous values
are recorded once under `WingHarness.Archive\Associations` (an empty value means
there was none). Turning the integration off, or uninstalling, restores them,
but only values that still match what this action wrote; a handler or icon the
user changed later is left alone. Windows' `UserChoice` always wins over the
extension default, so the *default application* changes only for a format the
user confirms in *Default apps*; the icon does not need that confirmation.

Upgrading from a release that registered only the shared `WingHarness.Archive`:
the extension values are replaced the next time the keys are written (toggling
the integration on, or the startup rewrite). Explorer then shows each format's
icon once the user's `UserChoice` names the format ProgID. A `UserChoice` that
still names the old shared ProgID keeps showing the executable's icon until the
user picks WingHarness again for that extension in *Default apps*. That value is
hash-protected and belongs to the user, so the app never rewrites it. Icon
caches can outlive `SHChangeNotify`; if an icon does not change, restart Explorer
or sign out and back in.

Lifecycle:

- **On** — write all keys, verify the ProgID and a verb read back, persist
  `integrationEnabled = true`, then call `SHChangeNotify(SHCNE_ASSOCCHANGED)`.
  A failed write rolls the keys back.
- **Off** — restore the extension defaults the associate action replaced, then
  remove the same list (including the `OpenWithProgids` **values** and the
  `Applications` tree), persist `false`, then `SHChangeNotify`.
- **Startup** — when `integrationEnabled` is true the keys are rewritten
  best-effort, so an upgrade or reinstall that ran the uninstall hook cannot
  silently lose them.
- **Uninstall** — `installer-hooks.nsh` removes the same list, key for key,
  after restoring the association backups. A test compares the hook and the
  runtime manifest in both directions.
- **Status** — enabled means the fallback ProgID's open command, every format
  ProgID's open command and at least one verb can be read back; a partially
  written set reads as disabled. Other platforms report `supported: false`.

## Double-click and launches

A plain image path (no flag) is a double click. It is routed by
`doubleClickMode`:

- `extract-sibling` — extract into a sibling folder;
- `extract-to` — extract into `extractToDirectory` (or the sibling folder the
  first time), keeping the task queued until the destination is chosen;
- `enqueue` — only add the archive to the queue.

For the first two modes the backend opens one progress window per task and
leaves the main window in the tray, both on a cold start
(`opens_progress_window` marks `main` hidden before it is built) and on a
forwarded single-instance launch. The routed request carries `windowed: true`,
so the archive page (when cached and still mounted) only refreshes its snapshot
instead of navigating or asking for the destination again. `enqueue` opens no
window and keeps the old page flow.

The `extract-to` folder picker is shown by the progress window. The chosen
folder is written back to `extractToDirectory` and the task starts; cancelling
the picker leaves the task pending with a **Start** button in the window.

Explorer starts one process per selected file. The single-instance callback
drops `argv[0]` and forwards the rest; invocations of the same verb are merged
for 400 ms, paths are deduplicated case-insensitively, and a request is capped
at 100 paths. `CompressZip`, `Compress7z` and `EnqueueCompress` merge into one
compression; `EnqueueExtract` makes one task per archive. `Open` requests are
not merged across invocations, so every double click keeps its own destination
prompt and its own progress window.

`archive_launch_drain` returns routed requests the page has not drained yet; the
page also deduplicates an event and a drain of the same request by `requestId`.
A request inside the debounce window is not drained yet, so the page cannot take
it before it is routed.

## Commands

| Command | Arguments | Returns |
| --- | --- | --- |
| `archive_tool_status` | — | `ArchiveToolStatus` |
| `archive_settings_get` | — | `ArchiveSettings` |
| `archive_settings_set` | `{ settings }` | The normalized settings that were written |
| `archive_tasks_snapshot` | — | `ArchiveTaskView[]` |
| `archive_task_logs` | `{ taskId }` | `ArchiveLogLine[]` |
| `archive_enqueue_extract` | `{ paths, request }` | `ArchiveTaskView[]` |
| `archive_enqueue_compress` | `{ paths, request }` | `ArchiveTaskView` |
| `archive_task_set_destination` | `{ taskId, destination }` | `ArchiveTaskView` |
| `archive_task_set_password` | `{ taskId, password }` | `void` |
| `archive_task_start` | `{ taskIds }` | `void` |
| `archive_task_cancel` | `{ taskId }` | `void` |
| `archive_task_remove` | `{ taskId }` | `void` |
| `archive_tasks_clear` | `{ finishedOnly }` | `void` |
| `archive_integration_status` | — | `ArchiveIntegrationStatus` |
| `archive_integration_set` | `{ enabled }` | `ArchiveIntegrationStatus` |
| `archive_launch_drain` | — | `ArchiveLaunchRequest[]` |

A command is only callable once it is named in all four lists: `all_commands!`
in `src/invoke.rs`, `COMMANDS` in `build.rs`, `capabilities/default.json`, and
`permissions/autogenerated/*.toml`.

### Events

| Event | Direction | Payload |
| --- | --- | --- |
| `archive:task` | backend → page | The whole `ArchiveTaskView` |
| `archive:log` | backend → page | `ArchiveLogLine` (`taskId`, `seq`, `level`, `message`, `atMs`) |
| `archive:launch` | backend → page | `ArchiveLaunchRequest` (`requestId`, `action`, `paths`, `taskIds`, `promptDestination`, `windowed`) |

### Errors

Errors are `{ code, message, detail? }`; `message` is English for logs and the
page translates by `code`.

| Code | Meaning |
| --- | --- |
| `tool-missing` | No 7-Zip was found |
| `tool-unavailable` | 7-Zip exists but cannot run or is older than 18 |
| `invalid-input` | Empty or relative path, unsupported format, output suffix mismatch, compound suffix, wrong input count, a password on a format without encryption |
| `not-found` | The task, source or input is gone |
| `busy` | The task is already running |
| `password-required` | The archive is encrypted and a password is needed |
| `wrong-password` | 7-Zip returned exit code 2 with a password supplied |
| `cancelled` | The user cancelled |
| `io` | A file, recycle-bin or registry operation failed |
| `internal` | Anything else |

## Data layout

```
<data dir>/archive/
├── settings.json
└── settings.json.bak-<unix seconds>   (only after an unreadable file)
```

```json
{
  "version": 1,
  "toolPath": null,
  "doubleClickMode": "extract-sibling",
  "extractToDirectory": null,
  "nestedExtraction": true,
  "flattenSingleSubdir": false,
  "concurrency": 2,
  "compressionLevel": 5,
  "threads": null,
  "integrationEnabled": false,
  "openAfterExtract": false,
  "keepWindowOpen": true,
  "minimizeToTray": false,
  "lowPriority": false,
  "deleteAfterExtract": false
}
```

- `doubleClickMode` is `extract-sibling`, `extract-to` or `enqueue`.
- `extractToDirectory` is the default for `extract-to`; `null` starts at the
  archive's own folder the first time. A folder chosen in the prompt is written
  back here.
- `integrationEnabled` is the desired state, not a cached read of the registry.
- `openAfterExtract` and `keepWindowOpen` are the progress window's two quick
  toggles; `minimizeToTray`, `lowPriority` and `deleteAfterExtract` are its
  miscellaneous menu items. All five are also editable in the Archive settings
  form. `keepWindowOpen` defaults to `true`; the other four default to `false`.
- New fields are `#[serde(default)]`; a file from a newer `version` is
  read-only and a save is refused rather than downgrading it.
- The write is staged as `settings.json.tmp`, flushed with `sync_all`, then
  renamed over the target under a process-wide lock; the staging file is
  removed on failure.
- An unreadable or unparseable file is moved to
  `settings.json.bak-<unix seconds>` and the defaults are used; a missing file
  loads the defaults and is never written back.
- The directory is `archive_core::paths::CONFIG_DIR`, set once in
  `src-tauri/src/lib.rs` to `config::dir().join("archive")`, so the file moves
  with the configured data directory.
- The task queue is **not** persisted: a restart starts with an empty queue.

## Limits and platform notes

- **Windows only.** The page and the engine compile elsewhere, but the
  Explorer integration reports `supported: false` and there is no Finder or
  Linux desktop action.
- **Classic context menu only.** No Windows 11 modern menu (sparse MSIX, a
  native shell DLL and Authenticode signing are out of scope).
- **External 7-Zip only.** Nothing is bundled or downloaded; `.001` split
  volumes are not recognised; Bandizip is not supported.
- **Estimated remaining time.** 7-Zip reports only a percentage, so the total
  time is estimated from elapsed time and progress; it starts at zero and is
  approximate.
- **No password memory.** There is no dictionary; an encrypted archive asks for
  its password once per task.
- **No archive browsing.** Reading archive contents is the File Preview
  feature's job, not this page's.
- **No cross-restart recovery.** A task that was running when the app exited is
  gone; there is no resume.
- **Trash-only deletion.** Every removal path goes through the recycle bin; a
  failure keeps the file and reports `io`.

## Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| "not allowed by ACL" | The command is missing from `build.rs` or `capabilities/default.json` |
| The tool badge says 7-Zip was not found | No `7z` on `PATH`, no registry entry, no common folder; set the path in the settings |
| Start does nothing | No pending task, or every pending task waits for a password |
| The context menu does not appear | The integration switch is off, or Explorer has not refreshed; toggle it or sign out |
| Only some menu items appear | A previous run wrote a partial set — status then reads disabled; toggle off and on |
| "Open with" shows no WingHarness | The `Applications\wingharness.exe` or `OpenWithProgids` values are missing; re-enable the integration |
| A double click opens only one of several files | Each selection is a separate invocation; they merge within 400 ms — a slow click sequence becomes separate requests |
| Nested archives were skipped | Their folder held two or more archives, which is skipped on purpose |
| The destination was removed after a failure | It was created by this run and depth was 1; an existing or in-place destination is kept |
| A task failed with `wrong-password` | The password was wrong; enter it again and press Unlock |
| `.tar.gz` output was refused | Compound suffixes are one archive per task; create the TAR first |
| Settings reset to the defaults | `settings.json` was unreadable; look for `settings.json.bak-*` |
| Changes from a newer build are read-only | The saved `version` is higher than this build supports |

## Licence

Reference only; no upstream code is in this repository. nest-unzip has no
licence file and was not ported; Zinnia is MPL-2.0 and was read for interaction
and registry layout only. The porting record is
[UPSTREAM_PROJECTS.md](../UPSTREAM_PROJECTS.md).
