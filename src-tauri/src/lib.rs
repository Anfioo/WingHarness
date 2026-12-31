// The agent-sync command layer lives under `commands/agent_sync/`; declaring
// it here keeps the module registration with the feature instead of editing
// the shared `commands/mod.rs` list.
#[path = "commands/agent_sync/mod.rs"]
mod agent_sync;
mod archive_window;
pub mod argus;
pub mod autostart;
pub mod browser;
pub mod ccs;
mod codeg;
mod commands;
pub mod config;
#[cfg(windows)]
mod conpty;
mod invoke;
pub mod logging;
mod mcphub;
mod notifications;
mod plugins;
pub mod proc;
pub mod projects;
mod sidebar;
mod theme;
use tauri::{Emitter, Manager};

// The three development plugins exist only behind the `dev-instrumentation`
// feature, which `scripts/tauri.mjs` turns on for `tauri dev`. Naming them in a
// release build that enables the feature keeps Cargo's unused-dependency lint
// quiet without keeping their code in the binary.
#[cfg(all(feature = "dev-instrumentation", not(debug_assertions)))]
use tauri_plugin_devdeck as _;
#[cfg(all(feature = "dev-instrumentation", not(debug_assertions)))]
use tauri_plugin_devtools as _;
#[cfg(all(feature = "dev-instrumentation", not(debug_assertions)))]
use tauri_plugin_pilot as _;

/// The three development plugins are opt-in, one environment variable each, so
/// a plain `pnpm tauri dev` starts without any of them:
///
/// - `WH_DEVTOOLS=1` — CrabNebula DevTools
/// - `WH_DEVDECK=1` — the resource monitor
/// - `WH_PILOT=1` — the tauri-pilot UI-testing bridge
///
/// They used to be registered unconditionally in debug builds; a debug startup
/// can overflow the main thread's stack, so they are now asked for by name and
/// can be bisected one at a time. The whole function sits behind
/// `dev-instrumentation`, which only `tauri dev` enables, so a packaged build
/// never compiles or links any of the three crates.
#[cfg(all(feature = "dev-instrumentation", debug_assertions))]
fn with_dev_plugins<R: tauri::Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    let mut builder = builder;
    // DevTools installs the tracing subscriber its plugin reads from, so its
    // `init` runs before it is mounted. `tauri-plugin-log` attaches the `log`
    // logger during setup, which DevTools bridges to tracing automatically.
    if dev_flag("WH_DEVTOOLS") {
        builder = builder.plugin(tauri_plugin_devtools::init());
    }
    if dev_flag("WH_DEVDECK") {
        builder = builder.plugin(tauri_plugin_devdeck::init());
    }
    if dev_flag("WH_PILOT") {
        builder = builder.plugin(tauri_plugin_pilot::init());
    }
    builder
}

/// `1` or `true` (any case) enables the plugin; anything else, or an unset
/// variable, leaves it off.
#[cfg(all(feature = "dev-instrumentation", debug_assertions))]
fn dev_flag(name: &str) -> bool {
    crate::config::dev_flag(name)
}

/// Build the `main` window from its `tauri.conf.json` record. It is declared
/// with `create: false` because a restore boot must not mount it at all; in
/// normal mode the setup hook builds it once the restore marker is ruled out.
fn create_main_window<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> tauri::Result<()> {
    if let Some(config) = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == "main")
        .cloned()
    {
        tauri::WebviewWindowBuilder::from_config(app, &config)?.build()?;
    }
    Ok(())
}

/// Brings the `main` window forward, rebuilding it when it no longer exists.
///
/// `main` is created once at startup and normally only hides on close, so the
/// common path is a show and a focus. A window that really was destroyed used
/// to leave every caller with nothing to show — the tray entries, a second
/// launch and the settings window's shortcut all looked the window up and
/// silently gave up. Rebuilding it from its config keeps those paths working
/// without a restart.
pub(crate) fn show_or_create_main_window<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> tauri::Result<()> {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        return Ok(());
    }

    // The request came after startup, so a login launch's "stay hidden" rule
    // must not apply to the window this creates.
    plugins::system_tray::mark_main_window_requested();
    create_main_window(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Install the panic hook before Tauri initialises, so any panic during
    // startup is captured in `logs/panic.log` even in a packaged build.
    logging::install_panic_hook();

    // Development-only instrumentation: the resource monitor, CrabNebula
    // DevTools and the tauri-pilot bridge. The feature is enabled for `tauri
    // dev` by `scripts/tauri.mjs`; inside it each plugin is registered only
    // when its environment variable is set (see `with_dev_plugins`). A packaged
    // build depends on none of the three crates.
    let builder = tauri::Builder::default();

    #[cfg(all(feature = "dev-instrumentation", debug_assertions))]
    let builder = with_dev_plugins(builder);

    let builder = builder
        .setup(|app| {
            // Both local and Git terminals share portable-pty's first DLL lookup.
            #[cfg(windows)]
            conpty::initialize(app.handle());
            // Click handling must be registered before any module can show a
            // notification: the plugin only reports clicks for notifications
            // shown while a listener exists.
            notifications::init(app.handle());
            // Configure WER LocalDumps for hard crashes once the data directory
            // is known, so access violations and stack overflows produce a dump.
            logging::install_crash_dumps(app.handle());
            // A cold start from a registered Markdown file opens that document
            // in its own window and leaves `main` in the tray.
            let startup_args: Vec<String> = std::env::args().skip(1).collect();
            let startup_md_paths = commands::file_association::md_paths_from_args(&startup_args);
            if !startup_md_paths.is_empty() {
                plugins::system_tray::mark_main_window_start_hidden();
            }
            // Hand the std-only modules the real config directory, so they do
            // not have to guess at `%APPDATA%`. MCP Hub hangs its own files off
            // `config::dir()/.mcphub` on demand — no separate init.
            let config_dir = app.path().app_config_dir().ok();
            if let Some(dir) = config_dir {
                config::init(dir);
                logging::attach_file_target(app.handle());
                // The archive settings are read while routing the startup argv, so
                // the directory has to be published before the main window check.
                let _ = archive_core::paths::CONFIG_DIR.set(config::dir().join("archive"));
                // The backup engine resolves its own directory first: a
                // pending restore marker means this boot hands the data
                // directory to the restore window and skips every module, so
                // nothing below may initialize and `main` must not exist.
                let backup_dir = config::dir().join("backup");
                backup_core::init(backup_dir.clone());
                if backup_core::startup::initialize(&backup_dir) {
                    // The tray popup and preview windows would mount their
                    // pages, and those pages call modules that must not run
                    // during a restore.
                    for label in ["tray-menu", "preview"] {
                        if let Some(window) = app.get_webview_window(label) {
                            let _ = window.destroy();
                        }
                    }
                    commands::backup::open_restore_window(app.handle())?;
                    return Ok(());
                }
                // A double-clicked archive opens its own progress window and
                // leaves `main` in the tray, like a `.md` document does.
                if archive_core::launch::opens_progress_window(&startup_args) {
                    plugins::system_tray::mark_main_window_start_hidden();
                }
                // `main` is declared with `create: false`: it is built here,
                // in normal mode only, once the restore marker is ruled out.
                create_main_window(app.handle())?;
                // The credential vault keeps `vault.whv` under
                // `<data dir>/vault`. It must be initialized before any module
                // state: the server, mail, database and FRP engines read their
                // secrets through its global handle. The idle timeout passed
                // here is only the startup fallback; the status command reads
                // the current value from `config.json` on every call.
                vault_core::engine::init(
                    config::dir().join("vault"),
                    config::load().vault.auto_lock_minutes,
                );
                // The idle-lock task is the only timer: every 30 seconds it asks
                // the engine whether the configured timeout has elapsed. The
                // config is re-read each tick so a settings change applies
                // without a restart. The engine reports `false` while locked.
                let lock_app = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    loop {
                        tokio::time::sleep(std::time::Duration::from_secs(30)).await;
                        let minutes = config::load().vault.auto_lock_minutes;
                        if let Some(engine) = vault_core::engine::try_global() {
                            if engine.idle_check(minutes).unwrap_or(false) {
                                let _ = lock_app
                                    .emit("vault:locked", serde_json::json!({ "reason": "idle" }));
                            }
                        }
                    }
                });
                // The task manager keeps `settings.json` under `<data dir>/argus`,
                // so the whole feature moves with the data directory like the
                // others. The state owns the sampler thread; exit stops it.
                let _ = argus_core::paths::CONFIG_DIR.set(config::dir().join("argus"));
                app.manage(argus::ArgusState::default());
                // Background monitoring and history pruning follow the
                // persisted settings; the thread stays idle when it is off.
                argus::start_background(app.handle());
                // The download engine keeps `downloads.db`, `settings.json`,
                // `categories.json` and the aria2 session files under
                // `<data dir>/moin`, so the whole feature moves with the data
                // directory. The directory has to be published before the state
                // is managed: `MoinState::engine()` resolves its files from it.
                let _ = moin_core::paths::CONFIG_DIR.set(config::dir().join("moin"));
                app.manage(moin_core::MoinState::new(app.handle().clone()));
                // One global progress batcher for the whole app: the engine
                // reports every chunk and this task folds them into a single
                // `moin:task-progress` batch per flush interval.
                let (flush, notify) = moin_core::state::progress_handles();
                moin_core::state::spawn_progress_flusher(app.handle().clone(), flush, notify);
                // The proxy has to reach the environment before the first HTTP
                // client is built anywhere in the app, and before any child
                // process is spawned, so it is applied right after the config
                // directory is known.
                config::apply_proxy_env(&config::load().proxy);
                // The browser-extension listener binds 127.0.0.1 on the port from
                // `settings.json`, and building it constructs the download
                // engine — which builds its HTTP client, and that client captures
                // the proxy from the environment at build time. Starting it must
                // therefore come *after* `apply_proxy_env`. It is a clone of the
                // same state, so it shares the one engine (and the one SQLite
                // pool) with the page; a port that is already taken only logs a
                // warning and never keeps the app from starting.
                moin_core::rpc::spawn(app.state::<moin_core::MoinState>().inner().clone());
                // The git engine keeps everything it persists — recent repos,
                // hosting accounts, and the window's own stores — under
                // `<data dir>/.git-repo`, next to `ccs/` and `.mcphub/`, so the
                // whole directory stays migratable. This must come after
                // `config::init`, which is what resolves the data directory.
                let _ = git_core::accounts::CONFIG_DIR.set(config::dir().join(".git-repo"));
                // The API client keeps its workspaces under
                // `<data dir>/.api-client`, resolved the same way and for the
                // same reason: everything the feature persists stays inside the
                // one directory that can be moved between machines.
                let _ = api_core::store::CONFIG_DIR.set(config::dir().join(".api-client"));
                // The SVN workspace keeps its recent-copies list and its
                // status snapshot cache under `<data dir>/.svn-workspace`, for
                // the same reason: one directory holds everything the feature
                // persists, and it can be moved between machines as a unit.
                let _ = svn_core::store::CONFIG_DIR.set(config::dir().join(".svn-workspace"));
                // Clash keeps its profiles, Prism patches and compiled output
                // in `<data dir>/clash` — the same folder the user drops
                // `mihomo.exe` into.
                let _ = prism_core::store::CONFIG_DIR.set(config::dir().join("clash"));
                let _ = prism_core::profiles::ensure_default();
                // The systools engine keeps its preferences (scan exclusions)
                // under `<data dir>/systools` — one directory that can move
                // between machines as a unit, like the features above.
                let _ = systools_core::paths::CONFIG_DIR.set(config::dir().join("systools"));
                // The server manager keeps its profiles and known-host records
                // under `<data dir>/server`; credentials go to the vault
                // instead, so this directory is safe to copy between machines.
                let _ = server_core::paths::CONFIG_DIR.set(config::dir().join("server"));
                // The FRP console keeps `frp.json`, one generated `frpc.toml`
                // per profile, pid records and rolled logs under
                // `<data dir>/frp`, so the whole feature moves with the data
                // directory.
                let _ = frp_core::paths::CONFIG_DIR.set(config::dir().join("frp"));
                // The Markdown editor keeps `settings.json`, `recent.json` and
                // `session.json` under `<data dir>/md-editor`, so the whole
                // feature moves with the data directory.
                let _ = md_editor_core::paths::CONFIG_DIR.set(config::dir().join("md-editor"));
                // The preview feature keeps `preview.json` and the rendered
                // presentation PDFs under `<data dir>/preview`, so the whole
                // feature moves with the data directory like the others.
                let _ = space_preview_core::paths::CONFIG_DIR.set(config::dir().join("preview"));
                // The archive page keeps `settings.json` under `<data dir>/archive`,
                // for the same reason. The state owns the task queue and the
                // settings snapshot; the integration switch is restored below.
                app.manage(archive_core::ArchiveState::new(app.handle().clone()));
                archive_core::launch::set_progress_window_opener(archive_window::open);
                // A cold start through a shell verb carries the paths in argv.
                // The plugin's own args[0] is the executable, so it is dropped.
                archive_core::launch::accept_args(app.handle().clone(), startup_args.clone());
                // `integrationEnabled` is the desired state: rewrite the keys on
                // every start so an upgrade or reinstall cannot silently lose
                // them. Best effort — a locked-down registry must not stop the
                // app from starting.
                let archive_integration_enabled = {
                    let state = app.state::<archive_core::ArchiveState>();
                    let settings = state
                        .settings
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                    let enabled = settings.integration_enabled;
                    drop(settings);
                    enabled
                };
                if archive_integration_enabled {
                    if let Err(error) = archive_core::integration::set_enabled(true) {
                        eprintln!("archive_integration_restore_failed error={error}");
                    }
                }
                // The Markdown file registration follows the same rule.
                commands::file_association::restore_md_association_at_startup();
                // The keyboard statistics page keeps `stats.json` and
                // `settings.json` under `<data dir>/keyboard-view`.
                let _ =
                    keyboard_view_core::paths::CONFIG_DIR.set(config::dir().join("keyboard-view"));
                app.manage(keyboard_view_core::KeyboardViewState::new());
                keyboard_view_core::start_background(app.handle());
                // The environment page keeps `history.json` and `scan_dirs.json`
                // under `<data dir>/mise`. The host data directory is published
                // too: the runtime probe looks for the app's own Scoop shims
                // below it, and it must never guess where that directory is.
                let _ = mise_core::paths::HOST_DATA_DIR.set(config::dir());
                let _ = mise_core::paths::CONFIG_DIR.set(config::dir().join("mise"));
                app.manage(mise_core::MiseState::default());
                // The mail engine keeps `onemail.db` (accounts, messages, FTS5,
                // outbox) and `settings.json` under `<data dir>/one-mail`. The
                // directory is sensitive: it holds mailbox passwords in clear
                // text, so it is named here once and never written elsewhere.
                let _ = one_mail_core::paths::CONFIG_DIR.set(config::dir().join("one-mail"));
                // one-mail opens raw TCP sockets for IMAP and SMTP, which never
                // see the proxy environment `apply_proxy_env` exports, so the
                // engine gets a live resolver instead: every connection reads
                // the same Settings → Proxy choice, including the Windows
                // system proxy the Clash page writes. Reading it per connection
                // means a saved change or a Clash toggle applies immediately.
                one_mail_core::proxy::install(|| {
                    let proxy = config::load().proxy;
                    let url = match proxy.resolved_mode() {
                        config::ProxyMode::None => None,
                        config::ProxyMode::Custom => {
                            let url = proxy.url.trim();
                            (!url.is_empty()).then(|| url.to_string())
                        }
                        config::ProxyMode::System => config::system_proxy_url(),
                    };
                    one_mail_core::proxy::ProxySettings {
                        url,
                        no_proxy: config::bypass_list(&proxy),
                    }
                });
                app.manage(one_mail_core::state::OneMailState::new(
                    app.handle().clone(),
                ));
                // Warm the mail database in the background so the first mail page
                // does not pay for SQLite opening and schema verification.
                let mail_app = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    let state = mail_app.state::<one_mail_core::state::OneMailState>();
                    if let Err(error) = state.pool().await {
                        eprintln!("one_mail_db_warmup_failed error={error}");
                    }
                });
                // The database tools keep the data sources, the saved passwords
                // and the query history under `<data dir>/db`, so the whole
                // feature moves with the data directory. The app-wide manager
                // caches a project root for relative SQLite paths; the commands
                // refresh it per call, so a project window needs no restart. A
                // project scoped engine is built on demand under
                // `<project>/.wh/db` and kept per root; its saved passwords
                // still go in the app's `secrets.json`.
                let dir = config::dir().join("db");
                let db = commands::db::DbState::new(
                    db_core::DbManager::new(dir.clone()),
                    db_core::Workspace::new(dir.clone()),
                    dir.join("secrets.json"),
                );
                app.manage(db);
                // The AI config sync engine keeps its repository clone, local
                // state and materialization manifests under
                // `<data dir>/agent-sync`. One state owns the directory and the
                // single engine lock; the in-app schedule loop is started here
                // and stopped on exit.
                let agent_sync_dir = config::dir().join("agent-sync");
                let agent_sync = agent_sync::AgentSyncState::new(agent_sync_dir);
                agent_sync.set_schedule_task(agent_sync::spawn_schedule_loop(
                    agent_sync.dir.clone(),
                    agent_sync.lock.clone(),
                ));
                app.manage(agent_sync);
                // `frpc` children outlive an abnormal exit; reap the ones a
                // previous run recorded before this one can spawn new ones.
                frp_core::orphan::cleanup_startup();
            } else {
                // Data directory unavailable: still show a window instead of
                // starting with no UI at all.
                create_main_window(app.handle())?;
            }
            // Registered unconditionally: the page must open (and say the data
            // directory is unavailable) rather than fail to resolve state.
            app.manage(prism_core::ClashState::new(app.handle().clone()));
            app.manage(server_core::ServerState::new(app.handle().clone()));
            app.manage(frp_core::FrpState::new(app.handle().clone()));
            app.manage(space_preview_core::state::PreviewState::default());
            app.manage(browser::BrowserState::default());
            // The Windows space agent hooks the keyboard while Explorer, the
            // desktop or Everything has focus. A0 leaves the entry point empty;
            // B2 implements the hook, the Shell COM reader and Everything.
            #[cfg(windows)]
            space_preview_core::agent::start(app.handle().clone());
            // The identifier is not asserted against `config::IDENTIFIER`: dev
            // builds override it (see `src-tauri/tauri.dev.conf.json`) so they
            // can run next to an installed build.
            // 首次运行：补齐可见应用默认值，并把本机已有的 CLI 配置导入为
            // 供应商、补官方条目。
            ccs::settings::ensure_initialized();
            tauri::async_runtime::block_on(ccs::seed::init());
            // Last, so every module the startup run may start already has its
            // directory and state. The call only schedules the run: it returns
            // immediately and waits out its initial delay on the async runtime.
            autostart::startup::spawn(app.handle().clone());
            // Document windows can now read the editor's saved launch preference.
            commands::file_association::open_md_paths(app.handle(), &startup_md_paths);
            Ok(())
        })
        .manage(commands::backup::BackupState::default())
        .manage(commands::updater::UpdateDownloadState::default())
        .manage(commands::claude_chat::ClaudeRuns::default())
        .manage(codeg::server::CodegState::default())
        .manage(mcphub::McpHubState::default())
        .manage(git_core::terminal::TerminalState::default())
        .manage(git_core::watcher::WatcherState::default())
        // The tray popup is show/hide-only and positioned on every open, so it
        // must not be tracked here: a run that exits while the menu is open
        // would save it as visible and pop it up on the next start. The browser
        // credentials popup is likewise anchored to the toolbar button on every
        // open and sizes itself to its content.
        .plugin(
            tauri_plugin_window_state::Builder::new()
                .with_denylist(&["tray-menu", "preview", "browser-credentials"])
                // Progress windows are one per task; their labels change every
                // time, so tracking them would only grow the saved state file.
                .with_filter(|label| !label.starts_with(archive_window::WINDOW_LABEL_PREFIX))
                .build(),
        )
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            // A second copy started by the login entry must not bring the main
            // window forward: the first copy may still be hidden in the tray.
            if crate::autostart::args_request_autostart(&args) {
                return;
            }
            // The shell hands every selected file its own invocation; the
            // plugin forwards argv with the executable at index 0.
            let forwarded: Vec<String> = args.into_iter().skip(1).collect();
            let md_paths = commands::file_association::md_paths_from_args(&forwarded);
            // Opening a Markdown document or double-clicking an archive should
            // only raise its own window, not pull the main window in front of it.
            let archive_open = archive_core::launch::opens_progress_window(&forwarded);
            if md_paths.is_empty() && !archive_open {
                // A destroyed window is rebuilt here too: a second launch must
                // bring the app up even when the tray no longer has a window to
                // show.
                if let Err(error) = crate::show_or_create_main_window(app) {
                    eprintln!("main_window_show_failed error={error}");
                }
            }
            archive_core::launch::accept_args(app.clone(), forwarded);
            commands::file_association::open_md_paths(app, &md_paths);
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(logging::plugin())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(plugins::system_tray::init());

    #[cfg(not(debug_assertions))]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());

    let _builder = all_commands!(builder).on_window_event(|window, event| {
        // The vault window's viewing session lives exactly as long as the
        // window. The vault itself may stay unlocked for the modules, so this
        // only ends the session rather than locking it.
        if matches!(event, tauri::WindowEvent::Destroyed) {
            if let Some(vault) = vault_core::engine::try_global() {
                if vault.end_session(window.label()) {
                    let _ = window
                        .app_handle()
                        .emit("vault:changed", serde_json::json!({}));
                }
            }
            // The browser tabs are raw wry child webviews, not Tauri webviews:
            // they hang off the main window's HWND and die with it, so their
            // handles are dropped here while the main thread still owns them.
            if matches!(window.label(), "main" | "server-manager") {
                browser::webview::drop_window_views(window.app_handle(), window.label());
            }
        }
        // Tauri only retints the webviews it owns; the browser's wry webviews
        // follow the main window's theme the same way.
        if let tauri::WindowEvent::ThemeChanged(theme) = event {
            if matches!(window.label(), "main" | "server-manager") {
                browser::webview::apply_theme(*theme);
            }
        }
    });
    let app = _builder
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app, event| {
        // A plugin started for the page it serves has no other owner: if it is
        // not stopped here it keeps running, and keeps the port it holds, long
        // after the window is gone.
        if let tauri::RunEvent::Exit = event {
            // A browser tab webview is a raw wry child window; drop the handles
            // while the event loop is still alive.
            browser::webview::drop_all_views(app);
            // The sampler thread is owned by the task manager page; leaving it
            // running would keep sampling after the window is gone.
            argus::shutdown(app);
            // The archive queue owns 7-Zip children and their worker threads;
            // they must not outlive the window.
            archive_core::shutdown(app);
            keyboard_view_core::shutdown(app);
            if let Some(moin) = app.try_state::<moin_core::MoinState>() {
                moin_core::shutdown(&moin);
            }
            // The listener holds a loopback port; releasing it here keeps the
            // next start from finding it busy.
            moin_core::rpc::stop();
            plugins::registry::stop_all_running();
            // The space agent owns a low-level keyboard hook and a STA worker;
            // leaking them would keep the hook installed after the app is gone.
            #[cfg(windows)]
            space_preview_core::agent::stop();
            // The Clash core is our child process: left alone it keeps the
            // proxy ports and the controller long after the window is gone.
            if let Some(clash) = app.try_state::<prism_core::ClashState>() {
                clash.shutdown();
            }
            // Gracefully shut down the MCP Hub gateway: abort the SSE accept
            // loop and kill any child MCP processes we spawned.
            let hub = app.state::<mcphub::McpHubState>();
            tauri::async_runtime::block_on(async move {
                hub.stop().await;
            });
            // SSH connections outlive their window: without this the app exits
            // with live sockets and keepalive tasks the OS has to reap.
            if let Some(servers) = app.try_state::<server_core::ServerState>() {
                tauri::async_runtime::block_on(servers.connections.close_all());
            }
            // `frpc` child processes hold the remote ports they were given:
            // leaving them running after the window is gone makes the next
            // start fail with "port already in use".
            if let Some(frp) = app.try_state::<frp_core::FrpState>() {
                frp.shutdown();
            }
            // Database pools hold sockets, and a manual-commit transaction is
            // still open on the server: close both before the process goes.
            if let Some(db) = app.try_state::<commands::db::DbState>() {
                tauri::async_runtime::block_on(db.shutdown());
            }
            // The mail engine holds a SQLite pool (and possibly a sync in
            // flight): stop both so the WAL is checkpointed before exit.
            if app
                .try_state::<one_mail_core::state::OneMailState>()
                .is_some()
            {
                one_mail_core::state::shutdown(app);
            }
            // codeg-server holds its port and keeps working — a database
            // client, a workspace scan — for as long as nothing kills it, and
            // the port it holds would fail the next start.
            if app.try_state::<codeg::server::CodegState>().is_some() {
                codeg::server::shutdown(app);
            }
            // A create task holds scratch files and an open archive: asking
            // it to stop lets it delete them before the process goes.
            if let Some(backup) = app.try_state::<commands::backup::BackupState>() {
                backup.cancel_running();
            }
            // The agent-sync schedule loop would keep ticking after the window
            // is gone; aborting it also releases the engine lock.
            if let Some(agent_sync) = app.try_state::<agent_sync::AgentSyncState>() {
                agent_sync.abort_schedule_task();
            }
            // The vault holds the derived key and the decrypted entries in
            // memory. Clearing them on the way out keeps the process from
            // exiting with them resident; the remembered key in the OS keychain
            // is deliberately kept.
            if let Some(vault) = vault_core::engine::try_global() {
                let _ = vault.lock(false);
            }
        }
    });
}
