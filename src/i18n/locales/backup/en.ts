const backup = {
  title: "Backup & restore",
  loading: "Loading…",
  tabs: {
    backup: "Back up",
    restore: "Restore",
    project: "Project",
  },
  common: {
    cancel: "Cancel",
    back: "Back",
    close: "Close",
    browse: "Browse…",
    cancelTask: "Cancel task",
    restart: "Restart",
    restartNow: "Restart now",
    confirm: "Confirm",
    done: "Done",
    dismiss: "Dismiss",
    busyClose: "A backup task is still running. Cancel it before closing the window.",
    busyHint: "Tabs are unavailable while a backup is running.",
    archivePath: "Archive: {{path}}",
  },
  steps: {
    completed: "Completed",
  },
  tier: {
    label: "Backup level",
    light: "Light",
    standard: "Standard",
    full: "Full",
    lightHint: "Settings and UI preferences only.",
    standardHint:
      "Settings, notes, mail, downloads and workspace data. Passwords and API keys are not included.",
    fullHint:
      "Everything, including the credential vault and other saved secrets. Double confirmation required.",
  },
  sensitivity: {
    public: "Public",
    normal: "Normal",
    private: "Private",
    secret: "Secret",
  },
  group: {
    core: "Core",
    content: "Content",
    workspace: "Workspace",
    dev: "Development",
    connection: "Connections",
    platform: "Platform",
    ai: "AI",
    external: "External",
  },
  item: {
    core: {
      config: {
        title: "Global settings",
        note: "Custom Codeg/CCS paths and a custom proxy are reset on restore; the standard tier strips proxy credentials.",
      },
      projects: {
        title: "Recent projects",
        note: "Project paths that do not exist on this machine are dropped on restore.",
      },
      sidebar: {
        title: "Sidebar layout",
        note: "Kept together with the custom icons.",
      },
      icons: {
        title: "Custom icons",
        note: "Kept together with the sidebar layout.",
      },
      tray: {
        title: "Tray menu",
        note: "The curated tray menu.",
      },
      plugins: {
        title: "Plugin state",
        note: "Only plugin ids and switches; plugin data is a separate item.",
      },
      uiSettings: {
        title: "UI preferences",
        note: "Theme, language and editor preferences. Applied once after the restore.",
      },
      preview: {
        title: "File preview preferences",
        note: "Preview and Space key preferences.",
      },
      systools: {
        title: "System tools preferences",
        note: "Scan exclusions and similar preferences.",
      },
      mdSettings: {
        title: "Markdown editor settings",
        note: "Editor preferences only; documents live in your own folders.",
      },
    },
    content: {
      notes: {
        title: "Notes",
        note: "All notes and attachments. The old notes folder is moved to .whbak on restore.",
      },
      mailDb: {
        title: "Mail database",
        note: "Accounts, cached messages and the outbox. Account passwords live in the vault, not here.",
      },
      mailSettings: {
        title: "Mail settings",
        note: "Mail preferences.",
      },
      moinDb: {
        title: "Download database",
        note: "Tasks and history. Request headers are cleared in the standard tier.",
      },
      moinSettings: {
        title: "Download settings",
        note: "The aria2 RPC token is never packed.",
      },
      moinCategories: {
        title: "Download categories",
        note: "Categories whose folders do not exist on this machine are cleared.",
      },
      claudeHistory: {
        title: "Claude workflow history",
        note: "Workflow families and their forks.",
      },
      mdRecent: {
        title: "Recently opened documents",
        note: "Missing files are filtered out on restore.",
      },
      mdSession: {
        title: "Editor session",
        note: "Open tabs and the active document.",
      },
    },
    workspace: {
      db: {
        title: "Database workspace",
        note: "Data sources, saved queries, history and window tabs.",
      },
      git: {
        title: "Git workspace",
        note: "Repositories, accounts and drafts. Tokens stay in the Windows keychain.",
      },
      svn: {
        title: "SVN workspace",
        note: "Recent copies, stashes and commit drafts.",
      },
      api: {
        title: "API client workspace",
        note: "Collections and request history. The standard tier clears authentication.",
      },
    },
    dev: {
      mise: {
        title: "mise history and scan folders",
        note: "Tool versions and the folders that are scanned.",
      },
      miseGlobal: {
        title: "Global mise configuration",
        note: "~/.config/mise/config.toml. May contain tokens or proxy credentials.",
      },
      scoopInventory: {
        title: "Scoop bucket and app list",
        note: "The restore report gives the commands to re-add buckets and reinstall apps.",
      },
      scoopPersist: {
        title: "Scoop app data",
        note: "The whole persist folder. Large, and may contain cookies and tokens.",
      },
      scoopPersistGlobal: {
        title: "Scoop app data (global)",
        note: "The whole global persist folder.",
      },
      pluginsPersist: {
        title: "Plugin data",
        note: "Plugin folders under Scoop persist. May contain API keys.",
      },
      scoopConfig: {
        title: "Global Scoop configuration",
        note: "~/.config/scoop/config.json. May contain a proxy with credentials.",
      },
    },
    conn: {
      servers: {
        title: "Server profiles",
        note: "SSH/SFTP profiles. Passwords and keys stay in the vault.",
      },
      hostKeys: {
        title: "SSH host keys",
        note: "Known host fingerprints.",
      },
      frp: {
        title: "FRP profiles",
        note: "Tunnel profiles. Tokens stay in the vault; runtime paths are cleared.",
      },
    },
    platform: {
      argus: {
        title: "Task manager settings",
        note: "Background monitoring starts off after a restore.",
      },
      clash: {
        title: "Clash settings",
        note: "Core settings and tests.",
      },
      clashProfiles: {
        title: "Clash profiles and subscriptions",
        note: "May contain node credentials and subscription tokens.",
      },
      codeg: {
        title: "Codeg data",
        note: "Database, tokens and sessions. The Codeg server is stopped while it is copied.",
      },
    },
    ai: {
      ccs: {
        title: "CC Switch library",
        note: "Contains plaintext API keys; only the full tier includes it.",
      },
      mcphub: {
        title: "MCP Hub configuration",
        note: "Contains environment values and tokens.",
      },
    },
    vault: {
      file: {
        title: "Credential vault",
        note: "The encrypted vault file. Its password is separate and is never in this archive.",
      },
    },
    project: {
      db: {
        title: "Project database workspace",
        note: "The project's .wh/db workspace: data sources, queries, history and window tabs.",
      },
    },
  },
  external: {
    system: {
      gitKeychain: {
        title: "Git credentials",
        detail:
          "Stored in the Windows keychain and cannot be exported. Reconnect each Git account.",
      },
      serverKeychain: {
        title: "Server credentials (v1)",
        detail:
          "Stored in the Windows keychain and cannot be exported. Enter them in the vault again.",
      },
      argusService: {
        title: "Task manager service",
        detail: "Install the optional service again from the Task Manager page.",
      },
      argusStartup: {
        title: "Task manager startup",
        detail: "Not restored. Enable it again if you use it.",
      },
      scoopLinks: {
        title: "Scoop links and environment",
        detail: "The Scoop page rebuilds the fixed links and the SCOOP variables.",
      },
      scoopApps: {
        title: "Scoop apps",
        detail: "Reinstall them with the bucket and app list from the restore report.",
      },
      clashSysProxy: {
        title: "System proxy",
        detail: "Apply the system proxy again from the Clash page.",
      },
      miseTools: {
        title: "mise tools",
        detail: "Run 'mise install' and 'mise reshim' after the restore.",
      },
      ccsProjection: {
        title: "CLI configuration projection",
        detail: "Switch the active provider again in CC Switch.",
      },
      browserExtension: {
        title: "Browser extension pairing",
        detail: "Pair the extension with the app again.",
      },
      codegServer: {
        title: "Codeg server",
        detail: "Download or reinstall the Codeg server from its page.",
      },
      frpRuntime: {
        title: "FRP runtime",
        detail: "Download frpc again; tunnel profiles are restored.",
      },
      vaultUnlock: {
        title: "Vault unlock",
        detail: "Unlock the vault with its password; the key is not in the archive.",
      },
      dataDirPointer: {
        title: "Data directory pointer",
        detail: "Rebuilt automatically on the next start.",
      },
      windowState: {
        title: "Window geometry",
        detail: "Not restored; windows reopen at their default size.",
      },
      sshKeys: {
        title: "SSH private keys",
        detail: "Not included. Copy them yourself if you need them.",
      },
      webviewProfile: {
        title: "WebView profile",
        detail: "Not restored; caches rebuild on demand.",
      },
      machineState: {
        title: "Machine settings",
        detail: "Registry, services and scheduled tasks are never changed.",
      },
      claudeSessions: {
        title: "Claude sessions",
        detail: "Not included by design. Use the CLI's own export.",
      },
      mcphubTokens: {
        title: "MCP Hub tokens",
        detail: "Never packed. Re-authorize connected services.",
      },
      logs: {
        title: "Logs",
        detail: "Not restored; they belong to the old machine.",
      },
      runtimeCaches: {
        title: "Runtime and caches",
        detail: "Downloaded again by each feature when needed.",
      },
    },
    dev: {
      scoopInventory: {
        title: "Scoop bucket and app list",
        detail: "Reinstall these buckets and apps with Scoop after a restore.",
      },
    },
  },
  plan: {
    title: "What to back up",
    size: "Size",
    files: "Files",
    scanning: "Scanning…",
    empty: "Nothing to back up.",
    selected: "{{count}} selected",
    warning: "Warnings",
  },
  warning: {
    scoopPersistReplacesPlugins:
      "Scoop app data replaces the whole persist folder, including plugin data. Select plugin data too, or its files will only remain in the .whbak copy.",
    "too-many-files": "An item holds more files than the backup limit allows.",
    "file-too-large": "A file is larger than the backup limit allows.",
    "item-missing": "This data was not found on this machine.",
    "scan-failed": "A folder could not be read; part of its contents may be missing.",
    "scoop-not-installed": "Scoop is not installed, so this item is skipped.",
    "data-dir-differs":
      "The archive was made in a different data directory. Its items are restored into the current one.",
    "scoop-unavailable": "Scoop is not installed, so this item is skipped.",
    "scoop-global-unavailable": "Scoop's global root is not available, so this item is skipped.",
    "target-unavailable": "The target location is not available, so this item is skipped.",
    "space-unknown": "The free disk space could not be determined.",
  },
  password: {
    label: "Backup password (at least 12 characters)",
    confirm: "Confirm password",
    mismatch: "The passwords do not match.",
    tooShort: "Use at least 12 characters.",
    show: "Show",
    hide: "Hide",
    deriving: "Deriving key…",
  },
  create: {
    output: "Save to",
    choose: "Choose file",
    outputRequired: "Choose a destination before starting.",
    start: "Create backup",
    progress: "Progress",
    cancel: "Cancel",
    cancelling: "Cancelling…",
    done: "Backup created.",
  },
  confirm: {
    title: "Include saved credentials?",
    body: "This archive will contain the credential vault and other saved secrets. Anyone with the archive and the password can read them.",
    acknowledge:
      "I understand this archive contains saved credentials and that losing the password loses them.",
    typeInclude: "Type INCLUDE to confirm",
    missing: "Tick the checkbox and type INCLUDE.",
    action: "Include sensitive items and back up",
  },
  history: {
    title: "Recent backups",
    empty: "No backups yet.",
    loadFailed: "Could not load the backup history.",
    retry: "Retry",
    tier: "Level",
    verify: "Verify",
    restore: "Restore",
    forget: "Remove record",
    confirmForget: "Remove this entry from the list? The archive file is not deleted.",
  },
  verify: {
    title: "Verify a backup",
    headerOnly: "Read the header without the password",
    decrypt: "Verify with the password",
    summary: "Archive",
    items: "Items",
    files: "Files",
    bytes: "Size",
    created: "Created",
    version: "App version",
    identifier: "App identifier",
    ok: "The archive is valid.",
  },
  restore: {
    title: "Restore",
    pickPackage: "Choose a backup file",
    schedule: "Restore after restart",
    scheduleAction: "Schedule restore",
    scheduled: "The restore runs after the app restarts.",
    restartRequired: "Restart the app to restore.",
    noPending: "No restore is scheduled.",
    cancelRestore: "Cancel restore",
    cancelScheduled: "Cancel schedule",
    cancelRestoreAction: "Cancel schedule and restart",
    confirmCancel: "Cancel the scheduled restore and restart normally?",
    selectedSummary: "Items to restore: {{items}}",
  },
  preflight: {
    title: "Restore preview",
    create: "Create",
    replace: "Replace",
    skip: "Skip",
    conflict: "Existing data",
    conflictCount: "Existing data ({{count}})",
    moreConflicts: "Show {{count}} more",
    required: "Required",
    spaceRequired: "Space needed",
    spaceFree: "Space available",
    noSpace: "Not enough free space on the target drive.",
    warning: "Warnings",
    nothingSelected: "No restorable item is selected, so there is nothing to confirm.",
  },
  apply: {
    confirm: "Replace the selected data?",
    action: "Replace selected data",
    replaceNote:
      "Existing files and folders are renamed to .whbak-<timestamp>; the archive replaces them.",
    applying: "Restoring…",
    cancelling: "Cancelling…",
  },
  report: {
    applied: "Restored",
    skipped: "Skipped",
    backups: "Previous data (.whbak)",
    external: "What to do next",
    restart: "Restart the app",
  },
  cleanup: {
    title: "Clean up",
    preRestore: ".whbak copies",
    tmp: "Temporary files",
    history: "History",
    all: "All",
    confirm: "Delete the selected files? This cannot be undone.",
    preRestoreAction: "Delete .whbak copies",
    tmpAction: "Delete temporary files",
    historyAction: "Remove history records",
    allAction: "Delete all listed items",
    preRestoreHint:
      "Only the .whbak copies named in the last restore report are deleted; backup archives are never touched.",
    done: "Cleanup complete.",
    deleted: "Cleanup complete. {{count}} item(s) removed.",
    failedCount: "{{count}} item(s) could not be removed.",
  },
  project: {
    title: "Project database workspace",
    root: "Project folder",
    choose: "Choose folder",
    empty: "No project selected.",
    onlyWorkspace: "Only the project's .wh/db workspace is backed up, not its source files.",
    noWorkspace: "This project has no .wh/db workspace yet.",
    vaultNote: "Database passwords are kept in the data directory, not in a project backup.",
  },
  status: {
    done: "Done",
    failed: "Failed",
    cancelled: "Cancelled",
    phase: {
      idle: "Idle",
      plan: "Planning",
      prepare: "Preparing",
      collect: "Collecting files",
      write: "Writing archive",
      finalize: "Finishing",
      read: "Reading archive",
      preflight: "Checking",
      apply: "Restoring",
      rewrite: "Adjusting paths",
      report: "Writing report",
      cleanup: "Cleaning up",
    },
  },
  error: {
    "not-found": "The archive or target folder was not found.",
    "invalid-input": "The request is missing or has an invalid value.",
    "already-running": "Another backup task is already running.",
    "weak-password": "Use a password with at least 12 characters.",
    "confirmation-required": "Confirm that the archive will include saved credentials.",
    "wrong-password": "The password is wrong or the archive is damaged.",
    corrupt: "The archive is damaged or incomplete.",
    "unsupported-version": "The archive was made by a newer version of the app.",
    "identifier-mismatch": "The archive belongs to a different app build.",
    "app-too-new": "The archive was made by a newer app version.",
    "too-large": "The backup exceeds a size or file-count limit.",
    "unsafe-path": "The archive contains an unsafe path.",
    "no-space": "There is not enough free space on the target drive.",
    "credential-in-standard":
      "This standard backup contains credentials. Use the full level instead.",
    "unsafe-sqlite-sidecar": "The archive contains SQLite journal files that must not be restored.",
    busy: "A database is busy. Close whatever is using it and try again.",
    cancelled: "The task was cancelled.",
    "not-implemented": "This backup feature is not available yet.",
    io: "A file operation failed.",
    internal: "An unexpected error occurred.",
  },
};

export default backup;
