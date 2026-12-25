# Startup and Elevation

The **启动** (Startup) section of the Settings window controls how the app
itself starts and which modules start with it. It owns only WingHarness's own
login registration: this is not a Windows startup-item scanner — the Task
Manager page's Startup tab and the System Tools page already list every entry on
the machine and stay as they are.

The section is reached at `/settings?section=autostart`; it has no route of its
own. The backend lives in `src-tauri/src/autostart/`, the persisted intent in
`config.json`'s `autostart` block and the observed state in
`<data dir>/autostart/state.json`.

## The two switches

The application-level switches describe the app's **target identity**, not the
current session:

| Start at sign-in | Run as administrator | Expected system entry | What a sign-in launch does |
| --- | --- | --- | --- |
| off | off | none | — |
| on | off | `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` value `WingHarness` | Starts hidden in the tray with `--autostart`, standard rights |
| off | on | none | A manual start stays standard; the section offers **Restart as administrator** |
| on | on | Scheduled task `WingHarness Autostart` | Starts hidden in the tray with `--autostart`, elevated |

Only one mechanism exists at a time. Switching between the two forms removes or
disables the other entry; the Run entry needs no elevation, the scheduled task
does. A save that cannot reach the system records `pending` instead of pretending
the change landed (see [Pending and external changes](#pending-and-external-changes)).

## Registration mechanics

Reads are best effort: a probe that cannot inspect the system reports "absent"
and the section still renders. Writes return the real error and are logged.

**The Run entry** (`src-tauri/src/autostart/windows.rs`) is written as
`"<current exe>" --autostart` — the path is quoted, so an install location with
spaces works. `runExists` is true when the value exists; `runRegistered` also
requires the path to equal the current executable (case- and
separator-insensitive, `\\?\` prefixes stripped) and the value not to be disabled
by Task Manager. Task Manager's disabled state lives in
`...\Explorer\StartupApproved\Run` as a 12-byte blob: an all-zero last eight
bytes mean enabled, a stamped time means disabled. Enabling writes the enabled
blob back.

**The scheduled task** is created through the Task Scheduler COM API:

- name `WingHarness Autostart`, author and description fixed;
- a logon trigger, `TASK_RUNLEVEL_HIGHEST`, the Administrators group SID with
  `TASK_LOGON_GROUP`;
- the action is the current executable with `--autostart`;
- no execution time limit, starts when available, runs on battery.

`taskRegistered` requires the task to be enabled and its action path and
arguments to match the current executable; a task left by an older install is
`taskExists` but not `taskRegistered`, and **Repair** rewrites it.

Development builds never write either entry: `dev_build()` is true under
`debug_assertions` or when the app identifier ends in `.dev`. The section
disables the two application-level switches and explains why; the module test
button still works.

## Elevation boundary

**Run as administrator elevates the whole app.** Every child process —
`frpc`, `mihomo`, plugin scripts — and every embedded page inherits the
administrator token. The switch is behind a confirmation dialog that says so,
because a plugin's scripts and the Codeg page are third-party code. A manual
start never raises UAC by itself: the saved intent only makes the section offer
**Restart as administrator**.

The restart (`autostart_restart_as_admin`) runs `ShellExecuteExW` with the
`runas` verb and `--restart-wait-pid=<current pid>`. The new process waits up to
10 seconds for the old one to exit before Tauri initialises, so ports, files and
children are released first. The old process exits after spawning the new copy,
which runs the normal `RunEvent::Exit` cleanup: Clash, FRP, Codeg, plugin
processes and the mail engine are stopped. Modules started by hand are **not**
restored automatically; modules set to start with the app are started again in
the new session. Dismissing UAC returns `cancelled` and leaves the current
process running.

## Pending and external changes

`pending` means the saved intent still needs administrator rights to reach the
system. It is set when a task operation fails or cannot be attempted unprivileged,
and is retried at the next elevated start; it is cleared once the system matches
the intent. The section always reads the real system state and never rewrites an
entry merely because it differs:

- an entry removed by regedit, System Tools or another tool shows up as missing;
- a Run value disabled in Task Manager's Startup tab reads as not registered;
- a task pointing at an old path reads as missing/stale.

The mismatch banner names the first matching case and offers **Repair**, which
re-applies the saved intent unconditionally. Repairing the Run entry works in a
standard session; task operations ask for the elevated restart instead. When
`pending` is set but the system already matches, it is not shown and the next
reconcile clears the flag.

## Which modules start

Every app start — login launch or manual — starts the enabled modules once,
four seconds after the setup hook, so the window does not wait for them. The
order is fixed:

| # | Module | What "start" means | Reason code when unavailable |
| --- | --- | --- | --- |
| 1 | Clash | `prism_core::commands::autostart_start`: starts the core, restores the saved mode and applies the system proxy when that setting is on; already running → skipped | `clash-missing`, `clash-no-config` |
| 2 | FRP | `frp_core::commands::frp_start_all`: every enabled tunnel in every profile; per-profile results are aggregated | `frp-no-runtime`, `frp-unreadable` |
| 3 | Mail | Starts the background sync loop at the mail settings' interval (1–1440 minutes, default 5); new mail raises a notification when the mail settings enable notifications and the `/one-mail` page is not open; clicking it brings the main window to `/one-mail` | `mail-no-accounts`, `mail-unavailable` |
| 4 | Plugins | Each selected plugin is started individually; failures are aggregated | `plugins-none-enabled` |
| 5 | Codeg | Installed mode only; a development checkout stays manual; already running → skipped | `codeg-not-installed` |

Between modules the startup run waits 1.5 seconds; the settings section's
**Test startup now** uses 300 ms. The startup task claims the orchestration slot
before its four-second delay, so a test click during that window answers `busy`
instead of running everything twice; manual and automatic runs never overlap.

A module that is unavailable while off has its switch disabled with the reason
shown. A module that became unavailable after it was enabled can still be
switched off, so it is never locked on. The plugin list is intersected with the
installed and enabled plugins on every save and again at startup, so an
uninstalled plugin cannot linger in the list.

Every run records its outcome in `state.json`: trigger (`startup` or `manual`),
start and finish time, and one entry per module with `started`, `skipped` or
`failed` plus an English technical detail. The section shows the last run as
five fixed rows. If any module failed, the startup run raises one summary
notification (the body is English); clicking it opens the settings window on
the Startup section.

The mail loop handles a busy sync (the page is syncing) and a locked vault as
normal states: both are logged and retried on the next cycle, and neither stops
the other modules.

## Commands

| Command | Purpose |
| --- | --- |
| `autostart_get` | The saved `autostart` configuration |
| `autostart_status` | Session elevation, development build, running flag, system entries, module availability, plugin list and last run |
| `autostart_set` | Saves the intent, reconciles the system entries when either switch changed, and reconciles the mail loop |
| `autostart_repair` | Re-applies the saved intent to the Run entry and the task |
| `autostart_run_now` | Runs the module startup once for the test button; `busy` while another run is queued or in flight |
| `autostart_restart_as_admin` | Relaunches elevated and exits; `cancelled` if UAC is dismissed |
| `autostart_is_admin` | Whether the current process is elevated |

## Files

| Path | Responsibility |
| --- | --- |
| `src-tauri/src/autostart/mod.rs` | The two startup flags and `dev_build()` |
| `src-tauri/src/autostart/models.rs` | DTOs, module order and error codes |
| `src-tauri/src/autostart/service.rs` | The command layer: get, status, save, repair, test run, plugin intersection |
| `src-tauri/src/autostart/registration.rs` | Expected target, system probe and reconcile |
| `src-tauri/src/autostart/windows.rs` | Run entry, StartupApproved, Task Scheduler COM, elevation, PID and desktop waits |
| `src-tauri/src/autostart/orchestrator.rs` | The ordered run, the concurrency slot and the last-run record |
| `src-tauri/src/autostart/availability.rs` | Module probes and reason codes |
| `src-tauri/src/autostart/mail.rs` | The background sync loop and its notification |
| `src-tauri/src/autostart/startup.rs` | The delayed startup run and the failure notification |
| `src-tauri/src/autostart/store.rs` | `state.json`: pending flag, last run, atomic writes and corrupt-file backup |
| `src-tauri/src/commands/autostart.rs` | The seven Tauri commands |
| `src-tauri/src/config/autostart.rs` | The `autostart` block of `config.json` |
| `src/windows/settings/autostart-section.tsx` | The Settings window section |
| `src/components/autostart/` | Application switches, mismatch banner, module rows, plugin list, last-run panel, layout |
| `src/hooks/use-autostart.ts` | Loading, immediate saves and actions |
| `src/commands/services/autostart/` | Typed wrappers and error discrimination |
| `src/i18n/locales/<code>/autostart.json` | Strings for every shipped language |

## Data layout

`config.json` holds the intent:

```json
{
  "autostart": {
    "launchAtLogin": true,
    "runAsAdmin": false,
    "modules": {
      "clash": true,
      "frp": false,
      "mail": true,
      "codeg": false,
      "plugins": ["notes"]
    }
  }
}
```

`<data dir>/autostart/state.json` holds what the app observed:

```json
{
  "version": 1,
  "registrationPending": false,
  "lastRun": {
    "startedAt": "2026-12-01T08:00:04Z",
    "finishedAt": "2026-12-01T08:00:19Z",
    "trigger": "startup",
    "entries": [{ "module": "mail", "status": "started", "detail": "Background sync active." }]
  }
}
```

Both files are written atomically (`.tmp`, flush, rename). A corrupt state file
is renamed to `state.json.bak-<unix seconds>` and defaults are used; it is never
deleted.

## Acceptance and known limitations

The automated gates cover configuration defaults and round-trips, the state
store, argument parsing, the expected-registration truth table, Run value
parsing and the StartupApproved blob, the orchestration order and plugin
intersection, the reason-code mapping and the mail interval. The interactive
items below need a packaged build and/or an elevated session; this development
worktree is a non-admin session and a debug build, and a debug build never writes
system entries by design.

| Item | Status |
| --- | --- |
| Section entry, deep link, dev-build disabling | Verified in code; dev build shows the hint and disables both application switches |
| Normal autostart (Run entry written/removed) | Not executed here; mechanism and parsing covered by unit tests |
| Administrator autostart (task registered/elevated) | Not executed here; requires a packaged build and an elevated session |
| Login launch hidden in the tray, no focus steal | Wiring verified; a real sign-in launch was not executed here |
| Manual launch shows the window | Wiring verified; not executed here |
| Module order, delays, failure aggregation | Unit tested; a full run was not executed here |
| Unavailable module reasons and disabled switches | Reason mapping unit tested; UI verified in code |
| External disable and Repair | Logic implemented; not executed against a real entry here |
| Task Manager disable detection | StartupApproved blob logic unit tested; real blobs on the machine match |
| Stale task cleanup after leaving admin mode | Reconcile logic implemented; requires an elevated session to execute |
| Last run panel and test button | Code path verified; not exercised in the running app here |
| Failure summary notification | Code path verified; not exercised here |
| Mail background sync, vault-locked skip | Loop and interval unit tested; a live IMAP account was not exercised here |
| Exit cleanup when restarting elevated | Existing `RunEvent::Exit` cleanup stops modules; a real restart was not exercised here |
| Updates keep the entry valid | Not verified; see below |

Known limitations and open questions from the design:

- **Notifications are English.** The startup failure summary and the new-mail
  body are fixed English strings; the `/one-mail` page localizes its own
  notifications while it is open.
- **Uninstall and upgrade leave system entries.** The NSIS installer does not
  run the app's removal code. After an uninstall, remove
  `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` value `WingHarness` and
  run `schtasks /delete /tn "WingHarness Autostart" /f` from an elevated prompt
  if the task was used.
- **Moving or reinstalling the app can leave a stale path.** The entry is
  rewritten only by a save or **Repair**; the section reads the path and offers
  Repair when it no longer matches. Whether the updater keeps the executable
  path stable was not verified in an elevated session.
- **An elevated session and the updater.** Tauri's updater and the NSIS
  `passive` installer have not been verified while the app runs elevated. If an
  update fails there, close the app and install the release normally; the
  startup entry remains and Repair can re-point it afterwards.
- **Early WebView2 at sign-in.** A `--autostart` launch waits up to 120 seconds
  for the desktop shell (`GetShellWindow`) before initialising, with a timeout
  that lets the app start anyway. A repeated cold login was not executed here.
- **Windows only.** Non-Windows builds report `not-supported` for task
  operations and never elevate; they are not part of the acceptance scope.
- **A second `--autostart` copy while the app runs** still performs the desktop
  wait before the single-instance check rejects it; the wait is bounded and the
  first copy stays hidden.

## Reference

The startup policy and the Windows elevation behaviour were studied in
**WingShot** (`.dev/Projects/WingShot`). Its licence grant is unclear, so no code
was copied; this implementation is written independently against the Windows
APIs. The planned `tauri-plugin-autostart` was rejected: it writes HKLM when
elevated, does not validate the executable path and does not quote a path with
spaces.
