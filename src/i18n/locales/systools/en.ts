const systools = {
  tabs: {
    uninstall: "Uninstall",
    optimize: "Optimize",
    analysis: "Analysis",
    duplicates: "Duplicates",
    largeFiles: "Large files",
  },
  common: {
    title: "System tools",
    openInNewWindow: "Open in new window",
    cancel: "Cancel",
    refresh: "Refresh",
    loading: "Loading…",
    empty: "Nothing to show yet.",
    notImplemented: "Not implemented yet.",
    retry: "Retry",
    open: "Open",
    showInFileManager: "Show in File Manager",
    deletePermanently: "Delete permanently",
  },
  errors: {
    notImplemented: "This feature is not implemented yet.",
    permissionDenied: "Permission denied.",
    operationFailed: "The operation failed.",
    invalidInput: "Invalid input.",
    operationBusy: "Another operation is already running.",
    operationCancelled: "The operation was cancelled.",
    persistenceFailed: "Could not save the result.",
    taskJoinFailed: "The operation could not be completed.",
    unknown: "Something went wrong.",
  },
  optimize: {
    title: "Optimize",
    subtitle: "Tune Windows settings that affect speed, privacy, and comfort.",
    scan: "Scan settings",
    rescan: "Scan again",
    cancelScan: "Cancel scan",
    scanning: "Reading system settings…",
    empty: "No system settings were found.",
    error: "The settings scan failed.",
    summary: {
      total: "{{count}} settings",
      recommended: "Recommended",
      optimized: "Optimized",
      unavailable: "Unavailable",
      selected: "{{count}} selected",
    },
    categories: {
      appearance: "Appearance",
      gaming: "Gaming",
      performance: "Performance",
      privacy: "Privacy",
      productivity: "Productivity",
      storage: "Storage",
      other: "Other",
    },
    items: {
      "windows_explorer_show-file-extensions": {
        name: "Show file extensions",
        description: "Identify real file types and reduce mistakes",
      },
      "windows_explorer_show-hidden-files": {
        name: "Show hidden files",
        description: "Display ordinary hidden items in File Explorer",
      },
      "windows_explorer_launch-this-pc": {
        name: "Open File Explorer to This PC",
        description: "Start new windows with drives and common locations",
      },
      "windows_explorer_compact-mode": {
        name: "Use compact file spacing",
        description: "Fit more files in the same Explorer window",
      },
      "windows_explorer_show-full-path": {
        name: "Show full paths in title bars",
        description: "Identify the current folder location more clearly",
      },
      "windows_explorer_show-item-checkboxes": {
        name: "Show item check boxes",
        description: "Select multiple files with visible check boxes",
      },
      "windows_explorer_hide-recent-files": {
        name: "Hide recent files",
        description: "Do not show recently opened files on Explorer Home",
      },
      "windows_explorer_hide-frequent-folders": {
        name: "Hide frequent folders",
        description: "Do not show frequently visited folders on Explorer Home",
      },
      "windows_taskbar_show-seconds": {
        name: "Show seconds in the taskbar clock",
        description: "Add seconds to the system clock",
      },
      "windows_taskbar_hide-task-view": {
        name: "Hide the Task View button",
        description: "Remove a taskbar button you may not use",
      },
      "windows_taskbar_hide-widgets": {
        name: "Turn off Windows Widgets",
        description: "Remove the taskbar entry and prevent the Widgets board from opening",
      },
      "windows_taskbar_disable-widgets-board": {
        name: "Turn off Windows Widgets",
        description: "Remove the entry and disable the Widgets board on newer Windows 11 builds",
      },
      "windows_taskbar_enable-end-task": {
        name: "Allow ending tasks from the taskbar",
        description: "End a process directly from the app icon's context menu",
      },
      "windows_taskbar_hide-search": {
        name: "Hide taskbar search",
        description: "Free taskbar space while keeping Start menu search available",
      },
      "windows_taskbar_align-left": {
        name: "Align taskbar icons left",
        description: "Move Start and application icons to the left",
      },
      "windows_taskbar_disable-animations": {
        name: "Turn off taskbar animations",
        description: "Reduce taskbar transitions for more immediate feedback",
      },
      "windows_desktop_prefer-performance-effects": {
        name: "Reduce Windows visual effects",
        description: "Turn off some animations and transparency to reduce rendering overhead",
      },
      "windows_personalization_dark-apps": {
        name: "Use dark mode for apps",
        description: "Use dark surfaces in supported applications",
      },
      "windows_personalization_dark-system": {
        name: "Use dark mode for Windows",
        description: "Use a dark taskbar and system interface",
      },
      "windows_gaming_enable-game-mode": {
        name: "Enable Game Mode",
        description: "Prioritize system resources while a game is running",
      },
      "windows_gaming_disable-capture": {
        name: "Turn off background game capture",
        description: "Reduce capture overhead when recording is not needed",
      },
      "windows_gaming_optimize-windowed-games": {
        name: "Optimize windowed games",
        description: "Enable a lower-latency presentation mode for compatible games",
      },
      "windows_performance_disable-background-store-apps": {
        name: "Limit background Store apps",
        description: "Reduce CPU and memory use by Store apps that are not in use",
      },
      "windows_privacy_disable-advertising-id": {
        name: "Turn off the advertising ID",
        description: "Prevent apps from using an ID for personalized ads",
      },
      "windows_privacy_disable-tailored-experiences": {
        name: "Turn off diagnostic data personalization",
        description: "Do not use diagnostic data for personalized tips and recommendations",
      },
      "windows_privacy_disable-activity-publishing": {
        name: "Stop sharing activities with other devices",
        description: "Do not publish this user's activity history to other devices",
      },
      "windows_privacy_disable-activity-upload": {
        name: "Stop uploading activity history",
        description: "Do not upload this user's activity history to the cloud",
      },
      "windows_content_disable-silent-app-installs": {
        name: "Block automatic suggested app installs",
        description:
          "Prevent Windows from adding suggested apps for the current user in the background",
      },
      "windows_content_disable-suggestions": {
        name: "Turn off system suggestions",
        description: "Reduce promotional suggestions in Start and Windows",
      },
      "windows_content_disable-lock-screen-tips": {
        name: "Turn off lock-screen tips",
        description: "Reduce tips and recommendations on the lock screen",
      },
      "windows_content_disable-welcome-experience": {
        name: "Turn off the post-update welcome experience",
        description: "Skip feature promotion pages after updates or sign-in",
      },
      "windows_content_disable-usage-tips": {
        name: "Turn off usage tips",
        description: "Reduce tips and recommendations shown while using Windows",
      },
      "windows_content_disable-notification-suggestions": {
        name: "Turn off notification suggestions",
        description: "Do not show system recommendations in Notification Center",
      },
      "windows_content_disable-device-setup-suggestions": {
        name: "Turn off device setup suggestions",
        description: "Stop prompts to finish setup or enable additional services",
      },
      "windows_search_disable-web-suggestions": {
        name: "Turn off web suggestions in Start",
        description: "Reduce web results and suggestions in Start menu searches",
      },
      "windows_storage_enable-storage-sense": {
        name: "Enable Storage Sense",
        description: "Let Windows remove temporary files automatically to free space",
      },
      "windows_desktop_reduce-menu-delay": {
        name: "Reduce menu opening delay",
        description: "Open submenus sooner after the pointer hovers over them",
      },
      "windows_explorer_enable-auto-suggest": {
        name: "Enable path and command suggestions",
        description: "Show matching suggestions in File Explorer's address bar and the Run dialog",
      },
      "windows_explorer_disable-aero-shake": {
        name: "Turn off shake-to-minimize windows",
        description: "Avoid minimizing other windows accidentally while dragging a window",
      },
      "windows_explorer_show-operation-details": {
        name: "Expand file operation details",
        description: "Show speed and remaining time while copying or moving files",
      },
      "windows_explorer_hide-sync-notifications": {
        name: "Turn off Explorer sync promotions",
        description: "Hide cloud-service recommendations in File Explorer",
      },
      "windows_explorer_classic-context-menu": {
        name: "Use the classic context menu",
        description: "Show the full context menu directly on Windows 11",
      },
      "windows_explorer_remove-cast-to-device": {
        name: "Remove Cast to device",
        description: "Hide the legacy media-casting entry from file context menus",
      },
      "windows_taskbar_show-all-tray-icons": {
        name: "Show all tray icons",
        description: "Keep app icons visible in the notification area",
      },
      "windows_taskbar_hide-weather": {
        name: "Hide taskbar weather",
        description: "Remove the weather and news entry on Windows 10",
      },
      "windows_taskbar_hide-search-policy": {
        name: "Hide taskbar search",
        description: "Hide the taskbar search entry on Windows 11 24H2 and later",
      },
      "windows_taskbar_hide-chat": {
        name: "Hide the taskbar chat button",
        description: "Remove unused chat or meeting shortcuts",
      },
      "windows_taskbar_hide-copilot": {
        name: "Hide taskbar Copilot",
        description: "Remove the Copilot entry from the taskbar",
      },
      "windows_windowing_disable-snap-assist": {
        name: "Turn off Snap Assist suggestions",
        description: "Do not show snap layouts while dragging or hovering windows",
      },
      "windows_gaming_disable-game-dvr": {
        name: "Turn off Game DVR",
        description: "Reduce background capture activity when recording is not needed",
      },
      "windows_privacy_disable-input-personalization": {
        name: "Turn off typing personalization",
        description: "Do not use typed content to train personalized input",
      },
      "windows_privacy_disable-ink-personalization": {
        name: "Turn off handwriting personalization",
        description: "Do not use handwriting to train personalized recognition",
      },
      "windows_privacy_disable-feedback-requests": {
        name: "Reduce Windows feedback prompts",
        description: "Reduce experience surveys and feedback requests shown by Windows",
      },
      "windows_privacy_disable-nearby-sharing": {
        name: "Turn off Nearby Sharing",
        description: "Disable nearby discovery and sharing when it is not needed",
      },
      "windows_privacy_disable-cross-device-experiences": {
        name: "Turn off cross-device experiences",
        description: "Prevent apps from continuing activities on other devices",
      },
      "windows_privacy_disable-language-list-sharing": {
        name: "Stop sharing the language list",
        description: "Do not send preferred languages to websites for personalization",
      },
      "windows_clipboard_disable-history": {
        name: "Turn off clipboard history",
        description: "Do not retain multiple copied items in Windows",
      },
      "windows_content_disable-spotlight": {
        name: "Turn off Windows Spotlight on the lock screen",
        description: "Stop rotating recommended images and content on the lock screen",
      },
      "windows_content_disable-phone-link-suggestions": {
        name: "Turn off Phone Link suggestions",
        description: "Reduce prompts to connect a phone to Windows",
      },
      "windows_content_disable-service-suggestions": {
        name: "Turn off Microsoft service suggestions",
        description: "Hide system notifications promoting Microsoft services",
      },
      "windows_content_disable-preinstalled-app-suggestions": {
        name: "Turn off preinstalled app suggestions",
        description: "Reduce recommended apps prepared for the current user",
      },
      "windows_edge_disable-sidebar": {
        name: "Turn off the Edge sidebar",
        description: "Hide the sidebar and Discover entry in Microsoft Edge",
      },
      "windows_edge_disable-personalization": {
        name: "Turn off Edge personalization",
        description: "Do not use browsing data to personalize Microsoft services",
      },
      "windows_edge_disable-recommendations": {
        name: "Turn off Edge recommendations",
        description: "Reduce feature promotions and recommended experiences in Edge",
      },
      "windows_edge_disable-web-widget": {
        name: "Turn off Edge web widgets",
        description: "Prevent Edge from providing news and search widgets on the desktop",
      },
      "windows_office_disable-optional-telemetry": {
        name: "Turn off optional Office diagnostics",
        description: "Do not send optional client diagnostic data from Microsoft 365 apps",
      },
      "windows_firefox_disable-telemetry": {
        name: "Turn off Firefox telemetry",
        description:
          "Prevent Firefox from uploading telemetry and retaining local telemetry archives",
      },
      "windows_ai_disable-recall-snapshots": {
        name: "Turn off Recall snapshots",
        description: "Prevent Recall from saving and analyzing records of screen activity",
      },
      "windows_ai_disable-copilot": {
        name: "Turn off Windows Copilot",
        description: "Disable the system Copilot entry when it is not used",
      },
      "windows_typing_disable-autocorrect": {
        name: "Turn off typing autocorrect",
        description: "Prevent Windows from automatically changing typed words",
      },
      "windows_typing_disable-spellcheck": {
        name: "Turn off typing spellcheck",
        description: "Do not mark spelling issues in Windows input surfaces",
      },
      "windows_typing_disable-text-prediction": {
        name: "Turn off text prediction",
        description: "Do not show predicted text suggestions while typing",
      },
      "windows_typing_disable-double-space-period": {
        name: "Turn off double-space period",
        description: "Do not insert a period after pressing Space twice",
      },
      "windows_accessibility_disable-sticky-keys-shortcut": {
        name: "Turn off the Sticky Keys shortcut",
        description: "Avoid opening Sticky Keys after repeatedly pressing Shift",
      },
      "windows_accessibility_disable-filter-keys-shortcut": {
        name: "Turn off the Filter Keys shortcut",
        description: "Avoid enabling Filter Keys after holding Shift",
      },
      "windows_accessibility_disable-toggle-keys-shortcut": {
        name: "Turn off the Toggle Keys shortcut",
        description: "Avoid enabling Toggle Keys after holding Num Lock",
      },
      "windows_desktop_reduce-hover-delay": {
        name: "Reduce pointer hover delay",
        description: "Make system controls that use pointer hover respond faster",
      },
      "windows_performance_reduce-crash-dump": {
        name: "Use smaller crash dumps",
        description: "Save disk space with minidumps, at the cost of less diagnostic detail",
      },
      "windows_privacy_disable-remote-assistance": {
        name: "Turn off Remote Assistance",
        description: "Prevent other people from connecting through Windows Remote Assistance",
      },
      "windows_performance_reduce-service-shutdown-timeout": {
        name: "Reduce the service wait time during shutdown",
        description:
          "Wait less for background services during shutdown; unresponsive services may be terminated sooner",
      },
      "windows_performance_disable-network-throttling": {
        name: "Remove multimedia network throughput limits",
        description:
          "Reduce Windows limits on multimedia network traffic; results depend on the network and app",
      },
      "windows_performance_remove-reserved-bandwidth": {
        name: "Set QoS reservable bandwidth to zero",
        description:
          "Affects only system or app traffic that uses QoS and usually does not improve general internet speed",
      },
      "windows_performance_multimedia-responsiveness": {
        name: "Raise gaming and multimedia priority",
        description:
          "Reserve less CPU time for background tasks, which may affect other background work",
      },
      "windows_performance_multimedia-no-lazy-mode": {
        name: "Schedule multimedia tasks more aggressively",
        description:
          "Reduce deferred scheduling for multimedia tasks, which may increase CPU use and power consumption",
      },
      "windows_performance_multimedia-always-on": {
        name: "Keep the multimedia scheduler active",
        description:
          "Keep multimedia task scheduling active, which may increase resource use while idle",
      },
      "windows_gaming_enable-hardware-gpu-scheduling": {
        name: "Enable hardware-accelerated GPU scheduling",
        description:
          "Move more scheduling to the GPU; results depend on the graphics driver and require a restart",
      },
      "windows_compatibility_disable-camera-frame-server": {
        name: "Use legacy camera compatibility mode",
        description:
          "May fix previews in some older camera apps, but can affect simultaneous camera access by multiple apps",
      },
      "windows_services_print-spooler-manual": {
        name: "Set the print service to manual start",
        description:
          "Keep the service from running continuously; it may need to be started before printing or using a virtual printer",
      },
      "windows_services_disable-sysmain": {
        name: "Disable SysMain preloading",
        description:
          "Reduce background preloading and disk activity, but cold app launches may be slower",
      },
      "windows_services_disable-compatibility-assistant": {
        name: "Disable Program Compatibility Assistant",
        description: "Stop compatibility detection and prompts for older applications",
      },
      "windows_services_disable-search-indexing": {
        name: "Disable Windows Search indexing",
        description: "Reduce background indexing, but make file and mail searches much slower",
      },
      "windows_services_disable-diagnostic-tracking": {
        name: "Disable diagnostic tracking",
        description:
          "Reduce Windows diagnostic data collection and some troubleshooting capability",
      },
      "windows_services_disable-error-reporting": {
        name: "Disable Windows Error Reporting",
        description: "Stop collecting and sending crash reports, reducing available diagnostics",
      },
      "windows_services_disable-sensors": {
        name: "Disable sensor services",
        description:
          "Turn off location and orientation sensors; convertible-device features may be affected",
      },
      "windows_services_disable-insider": {
        name: "Disable Windows Insider service",
        description: "Turn off Insider support when preview builds are not used",
      },
      "windows_services_disable-xbox-auth": {
        name: "Disable Xbox Live authentication",
        description: "Reduce Xbox background services; Game Pass and Xbox sign-in may stop working",
      },
      "windows_services_disable-fax": {
        name: "Disable the Fax service",
        description: "Stop the service from starting when Windows Fax is not used",
      },
      "windows_services_disable-media-player-sharing": {
        name: "Disable media player sharing",
        description: "Stop the background service when local-network media sharing is not used",
      },
      "windows_security_disable-system-restore": {
        name: "Disable System Restore",
        description: "Prevent new restore points; System Restore cannot be used after a failure",
      },
      "windows_security_disable-defender": {
        name: "Disable Microsoft Defender antivirus policy",
        description:
          "Substantially reduce malware protection; select only with another security solution",
      },
      "windows_security_disable-smartscreen": {
        name: "Disable Windows SmartScreen",
        description:
          "Stop reputation checks for unknown apps and downloads, reducing malicious-file protection",
      },
      "windows_network_disable-smb1": {
        name: "Disable SMB 1.0",
        description: "Turn off the legacy sharing protocol; older NAS devices may stop connecting",
      },
      "windows_network_disable-smb2": {
        name: "Disable SMB 2/3",
        description:
          "Break modern Windows file and printer sharing; use only when SMB is not needed",
      },
      "windows_security_disable-vbs": {
        name: "Disable virtualization-based security",
        description:
          "May improve some game performance but reduces credential and kernel isolation",
      },
      "windows_storage_disable-ntfs-last-access": {
        name: "Disable NTFS last-access updates",
        description: "Reduce metadata writes; software that relies on access times may be affected",
      },
      "windows_update_notify-before-download": {
        name: "Notify before downloading Windows updates",
        description: "Require action before downloads; security updates must be handled manually",
      },
      "windows_update_disable-peer-sharing": {
        name: "Turn off update sharing between devices",
        description:
          "Download from update servers without exchanging Windows updates with other PCs",
      },
      "windows_update_disable-preview-builds": {
        name: "Turn off Windows preview builds",
        description: "Stay on the public release channel instead of receiving Insider builds",
      },
      "windows_update_prevent-restart-when-logged-on": {
        name: "Do not auto-restart while signed in",
        description: "Prevent scheduled updates from restarting the PC while a user is signed in",
      },
      "windows_update_disable-automatic-updates": {
        name: "Turn off automatic Windows updates",
        description:
          "Only fetch updates after a manual check, which can delay important security fixes",
      },
      "windows_privacy_limit-diagnostic-data": {
        name: "Limit Windows diagnostic data",
        description: "Send only diagnostic data required for security, updates, and reliability",
      },
      "windows_update_exclude-driver-updates": {
        name: "Exclude drivers from Windows Update",
        description: "Prevent automatic driver replacement and maintain drivers manually",
      },
      "windows_update_disable-store-auto-updates": {
        name: "Disable Microsoft Store auto-updates",
        description: "Require manual installation of app updates and security fixes",
      },
      "windows_cloud_disable-onedrive-sync": {
        name: "Disable OneDrive file sync policy",
        description:
          "Block OneDrive sync without uninstalling the client or deleting existing files",
      },
      "windows_search_disable-cortana-policy": {
        name: "Disable Cortana policy",
        description:
          "Disable Cortana; some search features on older Windows versions may be affected",
      },
      "windows_input_disable-windows-ink": {
        name: "Disable Windows Ink Workspace",
        description: "Reduce pen features; not recommended for stylus and handwriting users",
      },
      "windows_clipboard_disable-cross-device-policy": {
        name: "Disable cross-device clipboard policy",
        description: "Prevent clipboard content from syncing between Microsoft account devices",
      },
      "windows_filesystem_enable-long-paths": {
        name: "Enable Win32 long paths",
        description: "Let compatible applications access paths longer than 260 characters",
      },
      "windows_setup_bypass-hardware-checks": {
        name: "Allow bypassing Windows 11 hardware checks",
        description:
          "Allow upgrades on unsupported CPU or TPM hardware, potentially losing official support",
      },
      "windows_time_use-utc-hardware-clock": {
        name: "Use UTC for the hardware clock",
        description:
          "Useful for Windows and Linux dual boot; usually unnecessary on Windows-only systems",
      },
      "windows_power_disable-modern-standby": {
        name: "Disable Modern Standby",
        description:
          "Attempt to use legacy sleep; devices without support for it may not sleep correctly",
      },
      "windows_power_disable-hibernation": {
        name: "Disable hibernation",
        description:
          "Reduce hibernation-related disk use, but hibernation and Fast Startup may be unavailable",
      },
      "windows_recovery_enable-registry-backups": {
        name: "Enable periodic registry backups",
        description:
          "Let Windows create registry backups using a small amount of system-drive space",
      },
      "windows_login_enable-verbose-status": {
        name: "Show verbose sign-in status",
        description: "Show system steps during sign-in and shutdown to help diagnose delays",
      },
      "windows_explorer_show-status-bar": {
        name: "Show the File Explorer status bar",
        description: "Display item counts and selected file information at the bottom",
      },
      "windows_explorer_separate-process": {
        name: "Run folder windows in a separate process",
        description: "Limit the impact of one window crashing at a small memory cost",
      },
      "windows_explorer_restore-folders-at-login": {
        name: "Restore folder windows after sign-in",
        description: "Reopen File Explorer windows that were left open before sign-out",
      },
      "windows_explorer_disable-sharing-wizard": {
        name: "Use advanced sharing settings",
        description:
          "Turn off the simplified sharing wizard and manage sharing through advanced permissions",
      },
      "windows_taskbar_hide-badges": {
        name: "Hide taskbar app badges",
        description: "Do not show unread counts or alert marks on application icons",
      },
      "windows_taskbar_disable-flashing": {
        name: "Turn off taskbar flashing",
        description: "Do not flash taskbar icons when an application requests attention",
      },
      "windows_taskbar_hide-window-sharing": {
        name: "Hide taskbar window sharing",
        description: "Do not offer direct window sharing from the taskbar during calls",
      },
      "windows_taskbar_show-desktop-corner": {
        name: "Enable the taskbar Show Desktop corner",
        description: "Click the far-right taskbar corner to show the desktop quickly",
      },
      "windows_personalization_disable-transparency": {
        name: "Turn off transparency effects",
        description: "Reduce translucent rendering in Start, the taskbar, and system surfaces",
      },
      "windows_search_disable-highlights": {
        name: "Turn off search highlights",
        description: "Remove trending content and suggestions from Windows Search",
      },
      "windows_start_disable-recommendations": {
        name: "Turn off Start menu recommendations",
        description: "Reduce tips, shortcuts, and application suggestions in Start",
      },
      "windows_start_disable-account-notifications": {
        name: "Turn off Start account notifications",
        description: "Hide Microsoft account and sync suggestions from Start",
      },
      "windows_explorer_confirm-file-delete": {
        name: "Confirm before deleting files",
        description: "Show a confirmation before deleting files or moving them to the Recycle Bin",
      },
      "windows_explorer_use-manual-default-printer": {
        name: "Keep the selected default printer",
        description: "Stop Windows from changing it based on the most recently used printer",
      },
      "windows_taskbar_show-on-all-displays": {
        name: "Show the taskbar on all displays",
        description: "Keep the taskbar available on every screen in multi-display setups",
      },
      "windows_gaming_disable-game-bar-controller": {
        name: "Do not open Game Bar from a controller",
        description: "Prevent controller buttons from opening Game Bar accidentally",
      },
      "windows_gaming_disable-game-bar-tips": {
        name: "Turn off Game Bar tips",
        description: "Hide Game Bar feature and recording suggestions",
      },
      "windows_gaming_disable-dynamic-lighting": {
        name: "Turn off Windows Dynamic Lighting",
        description: "Reduce lighting control and background activity when RGB is not needed",
      },
      "windows_gaming_disable-app-lighting-control": {
        name: "Stop apps controlling Dynamic Lighting",
        description: "Prevent foreground apps from taking over device lighting",
      },
      "windows_start_hide-recently-added-apps": {
        name: "Hide recently added apps",
        description: "Do not highlight newly installed apps in Start",
      },
      "windows_start_hide-most-used-apps": {
        name: "Hide most-used apps",
        description: "Do not expose app usage patterns in Start",
      },
      "windows_start_hide-recent-items": {
        name: "Hide recently opened items",
        description: "Do not show recent files in Start or jump lists",
      },
      "windows_edge_limit-diagnostic-data": {
        name: "Send only required Edge diagnostics",
        description: "Do not send optional browser usage and website diagnostic data",
      },
      "windows_security_disable-autorun": {
        name: "Turn off AutoRun for all drives",
        description: "Prevent programs from running automatically when media is inserted",
      },
      "windows_network_disable-llmnr": {
        name: "Turn off LLMNR local name resolution",
        description:
          "Disable local multicast name resolution to reduce spoofing and credential exposure risks",
      },
      "windows_update_enable-microsoft-product-updates": {
        name: "Update other Microsoft products",
        description: "Get updates for Office and other products through Windows Update",
      },
      "windows_update_enable-restart-notifications": {
        name: "Notify when updates need a restart",
        description: "Show a clear reminder when a restart is required to finish updating",
      },
      "windows_explorer_remove-shortcut-suffix": {
        name: "Do not add “Shortcut” to new shortcut names",
        description:
          "Applies to new shortcuts created in File Explorer for the current user. Existing names stay unchanged. The original setting can be restored. Sign out and back in or restart to apply",
      },
      "windows_explorer_hide-shortcut-arrows": {
        name: "Hide shortcut arrows",
        description:
          "Hide shortcut arrows on the desktop and in File Explorer, with an option to restore them. Requires administrator approval, affects all users, and takes effect after restarting Windows. Unavailable when another tool has configured the arrows",
      },
    },
    status: {
      recommended: "Can be optimized",
      optimized: "Optimized",
      unavailable: "Unavailable",
      unknown: "Unknown",
    },
    risk: {
      standard: "Standard",
      caution: "Caution",
      high: "High risk",
    },
    kind: {
      oneClick: "One-click",
      custom: "Custom",
    },
    badges: {
      requiresRestart: "Restart required",
      requiresElevation: "Needs admin",
      restoreAvailable: "Restore available",
    },
    actions: {
      optimize: "Optimize",
      restore: "Restore default",
      details: "Details",
      selectAll: "Select all",
      clear: "Clear selection",
      apply: "Review changes",
    },
    categorySummary: "{{optimized}} / {{total}} optimized",
    queue: {
      title: "Pending changes",
      empty: "No pending changes.",
      count: "{{count}} item(s)",
    },
    plan: {
      title: "Review optimization",
      description: "{{count}} setting(s) will change.",
      confirm: "Apply",
      cancel: "Cancel",
      requiresRestart: "Some changes need a restart.",
      requiresElevation: "Windows will ask for administrator approval.",
      skipped: "{{count}} skipped",
    },
    skipReasons: {
      alreadyOptimized: "Already optimized.",
      alreadyDefault: "Already at the default value.",
      catalogExpired: "The scan is out of date; scan again.",
      settingChanged: "The setting changed after the scan.",
      settingMissing: "The setting is no longer available.",
      stateUnavailable: "The current value could not be read.",
      unsupported: "This setting cannot be changed here.",
    },
    riskDialog: {
      title: "Apply a high-risk setting?",
      description:
        "This setting can affect system behavior. Only continue if you understand the change.",
      confirm: "Continue",
      cancel: "Cancel",
    },
    result: {
      title: "Optimization finished",
      changed: "{{count}} changed",
      failed: "{{count}} failed",
      restartRequired: "Restart Windows to finish.",
      recoveryAvailable: "A recovery point is available.",
    },
    failureReasons: {
      settingChanged: "The setting changed.",
      permissionDenied: "Permission denied.",
      unsupported: "Unsupported setting.",
      verificationFailed: "The change could not be verified.",
      platformFailure: "Windows reported a failure.",
      userCancelled: "Administrator approval was cancelled.",
    },
    rollback: {
      title: "Recovery",
      description: "Restore the values recorded before the last change.",
      restore: "Restore previous values",
      restoring: "Restoring…",
      restored: "Previous values restored.",
      failed: "Could not restore the previous values.",
      unavailable: "No recovery point is available.",
    },
    toast: {
      scanFailed: "Could not scan system settings.",
      scanCancelled: "Scan cancelled.",
      planFailed: "Could not prepare the change.",
      applied: "System settings updated.",
      applyFailed: "Could not update the system settings.",
      rollbackApplied: "Previous values restored.",
      rollbackFailed: "Could not restore the previous values.",
    },
    detail: {
      title: "System setting",
      settingId: "Setting ID",
      category: "Category",
      risk: "Risk",
      status: "Status",
      recommended: "Recommended",
      requiresRestart: "Restart required",
      close: "Close",
      yes: "Yes",
      no: "No",
    },
  },
  uninstall: {
    actions: {
      scan: "Scan installed apps",
      rescan: "Scan again",
      scanning: "Scanning…",
      cancel: "Cancel",
      openWindowsApps: "Open Windows Installed apps",
      clearFilters: "Clear filters",
      clearSelection: "Clear selection",
      uninstall: "Uninstall",
      preview: "Preview",
      cancelExecution: "Cancel uninstall",
      done: "Done",
      selectApplication: "Select {{name}}",
      close: "Close",
    },
    columns: {
      name: "Application",
      version: "v{{version}}",
      installed: "Installed",
      size: "Size",
      status: "Status",
      unknownDate: "Unknown",
      unknownSize: "—",
    },
    filters: {
      searchPlaceholder: "Search name, publisher, or identifier",
      publisher: "Publisher",
      allPublishers: "All publishers",
      source: "Source",
      sources: {
        all: "All sources",
        registry: "Registry",
        store: "Microsoft Store",
        winget: "Package managers",
      },
      sort: "Sort by",
      sortName: "Name",
      sortSize: "Size",
      sortInstallDate: "Install date",
      ascending: "Ascending",
      descending: "Descending",
      ascendingShort: "Asc",
      descendingShort: "Desc",
    },
    summary: {
      total: "{{count}} applications",
      ready: "{{count}} ready",
      blocked: "{{count}} blocked",
      estimatedSize: "{{bytes}} on disk",
      selected: "{{count}} selected",
      selectedSize: "{{bytes}} selected",
    },
    capabilities: {
      ready: "Ready",
      applicationRunning: "Running",
      requiresElevation: "Needs admin",
      protectedApplication: "Protected",
      viewOnly: "View only",
    },
    sources: {
      windowsRegistry: "Registry",
      windowsMsi: "MSI",
      windowsAppx: "Microsoft Store",
      winget: "WinGet",
      steam: "Steam",
      scoop: "Scoop",
      chocolatey: "Chocolatey",
    },
    systemKinds: {
      unclassified: "Application",
      windowsSystemPackage: "Windows system package",
      windowsBuiltinApp: "Windows built-in app",
      windowsSharedPackage: "Windows shared package",
      sharedRuntime: "Shared runtime",
    },
    installerKinds: {
      windowsMsi: "Windows Installer",
      windowsAppx: "Microsoft Store app",
      windowsScoop: "Scoop",
      windowsChocolatey: "Chocolatey",
      windowsRegistered: "Registered application",
      unknown: "Unknown installer",
    },
    executionModes: {
      silent: "Silent",
      interactive: "Interactive",
      externalClient: "External uninstaller",
    },
    recordStates: {
      installed: "Installed",
      orphanedRegistration: "Orphaned registration",
    },
    componentKinds: {
      applicationBinary: "Application files",
      nativeInstaller: "Installer",
      cache: "Cache",
      applicationSupport: "Application support",
      preferences: "Preferences",
      logs: "Logs",
      savedState: "Saved state",
      sandboxContainer: "Sandbox container",
      webData: "Web data",
    },
    componentRisks: {
      required: "Required",
      rebuildable: "Rebuildable",
      userData: "User data",
    },
    diagnostics: {
      commandMissing: "The uninstall command is missing.",
      commandUnreadable: "The uninstall command could not be read.",
      invalidCommand: "The uninstall command is invalid.",
      relativeExecutable: "The uninstaller path is relative.",
      unresolvedEnvironment: "The uninstaller path contains an unresolved environment variable.",
      executableMissing: "The uninstaller executable is missing.",
      executableAccessDenied: "Access to the uninstaller was denied.",
      executableProbeFailed: "The uninstaller could not be checked.",
      invalidExecutable: "The uninstaller executable is invalid.",
      unsupportedCommandHost: "The uninstaller uses an unsupported command host.",
      registrationConflict: "Another registration conflicts with this application.",
    },
    reasons: {
      applicationUnavailable: "The application is no longer available.",
      applicationRunning: "The application is still running.",
      processStateUnavailable: "The process state could not be read.",
      catalogChanged: "The catalog changed after the plan was created.",
      componentUnavailable: "A component no longer exists.",
      componentChanged: "A component changed after the plan was created.",
      unsupportedExecutor: "This item cannot be removed by the executor.",
      executionAborted: "The uninstall was stopped.",
      externalUninstallerContinuing: "The application's uninstaller is still running.",
      permanentDeleteFailed: "A file or folder could not be deleted.",
      recoveryRequired: "Manual cleanup is required.",
      nativeInstallerFailed: "The application's uninstaller failed.",
      removalUnconfirmed: "The removal could not be confirmed.",
      nativeInstallerFailedAfterRemoval: "The uninstaller failed after files were removed.",
      verificationFailed: "The result could not be verified.",
    },
    scanning: {
      title: "Scanning installed applications",
      description: "Reading the Windows inventory, components, and running processes.",
      cancelling: "Cancelling…",
      stages: {
        discoveringApplications: "Discovering applications",
        checkingProcesses: "Checking running processes",
        validatingApplications: "Validating registrations",
      },
    },
    notices: {
      catalogUnavailableTitle: "Uninstall is unavailable",
      catalogUnavailable: "This catalog is read-only. Scan again to refresh the application list.",
      executionUnsupportedTitle: "Uninstall is not supported",
      executionUnsupported: "Uninstalling applications is not available on this system.",
      inventoryIncompleteTitle: "Incomplete inventory",
      inventoryIncomplete:
        "Some installed applications could not be read; the list may be missing entries.",
      protectedApplication: "Windows protects this application and will not let it be uninstalled.",
      viewOnly: "This application cannot be uninstalled from here.",
      noComponents: "No removable components were found for this application.",
    },
    empty: {
      title: "No applications found",
      description:
        "Scan to list installed applications and remove the leftovers they leave behind.",
    },
    emptyFiltered: {
      title: "No matching applications",
      description: "Try another search term or clear the filters.",
    },
    plan: {
      title: "Review uninstall ({{count}})",
      description: "The selected applications and their components will be removed.",
      preparing: "Preparing the uninstall plan…",
      preparingDescription: "Checking components and building a reviewable plan.",
      authorizationPrompt: "Uninstall the selected applications",
      applications: "Applications",
      expectedBytes: "Plan size",
      estimatedLeftover: "Leftover estimate",
      perApplication: "Per application",
      files: "{{count}} files",
      processes: "Processes to close",
      processIdsUnavailable:
        "Process IDs are not available; affected processes are matched by name.",
      processesNone: "No running processes were detected.",
      risks: "Risks",
      riskNativeInstaller:
        "This application uses its own uninstaller; Windows may show additional prompts.",
      riskUserData: "Selected components include user data.",
      riskIncompleteData: "Related data could not be fully inspected; leftovers may remain.",
      riskRelatedPaths: "{{count}} possible related paths are outside this plan and will remain.",
      risksNone: "No additional risks were detected.",
      previewSummary: "Previewed {{applications}} applications, {{items}} items.",
      previewBytes: "About {{bytes}} can be released.",
      previewFailed: "{{count}} items cannot be removed.",
      executingTitle: "Uninstalling {{name}}…",
      executingTitleGeneric: "Uninstalling applications…",
      executingDescription: "Keep this window open until the uninstall finishes.",
      doneTitle: "Uninstall finished",
      doneDescription: "Review the per-application results below.",
      progress: "{{completed}} of {{total}} applications",
      doneStage: "Finished",
      released: "Released",
      failedApplications: "Failed",
      skippedApplications: "Skipped",
      restartRequired: "Restart Windows to finish removing some components.",
      cancelling: "Cancelling…",
      pending: "Waiting",
      executingStageItem: "Uninstalling…",
      resultCompleted: "Completed",
      resultCancelled: "Cancelled",
      resultFailed: "Failed",
      unknownApplication: "Unknown application",
      states: {
        pending: "Pending",
        active: "Running",
        completed: "Completed",
        cancelled: "Cancelled",
        failed: "Failed",
      },
      stages: {
        validating: "Validating",
        uninstalling: "Uninstalling",
        finalizing: "Finishing",
      },
    },
    details: {
      identity: "Identity evidence",
      productName: "Product name",
      fileDescription: "File description",
      companyName: "Company",
      packageIdentity: "Package identity",
      identityFailed: "Identity details could not be read.",
      identityUnavailable: "No identity details are available.",
      catalog: "Catalog",
      primaryIdentifier: "Identifier",
      systemKind: "Kind",
      executionMode: "Execution",
      applicationPath: "Application path",
      installed: "Installed",
      lastUsed: "Last used",
      estimatedSize: "Estimated size",
      totalSize: "Measured size",
      sources: "Sources",
      components: "Components",
      componentsEmpty: "No components were detected.",
      fileCount: "{{count}} files",
      runningProcesses: "Running processes",
      runningProcessesEmpty: "No running processes detected.",
      possibleRelatedPaths: "Possible related paths",
      possibleRelatedPathsDescription:
        "These paths may belong to the application and are not included in the uninstall plan.",
    },
    leftovers: {
      title: "Leftovers",
      summary: "{{count}} items · {{bytes}}",
      scan: "Scan for leftovers",
      rescan: "Scan again",
      scanning: "Scanning…",
      cancelling: "Cancelling…",
      cancelScan: "Cancel scan",
      cancelDelete: "Cancel deletion",
      empty: "Scan for files and settings left behind by removed applications.",
      counts: "{{count}} leftovers · {{files}} files · {{bytes}}",
      skipped: "{{count}} skipped",
      accessLimited: "Some locations could not be read.",
      resultSummary: "Deleted {{affected}} items, {{bytes}} released; {{failed}} failed.",
      deleteFailed: "Deletion failed.",
      emptyGroups: "No leftovers were found.",
      stages: {
        preparing: "Preparing",
        uninstallRegistry: "Reading uninstall registry",
        orphanRegistryGroups: "Checking orphan registry groups",
        dataDirectories: "Scanning data directories",
        shortcuts: "Checking shortcuts",
      },
      groupSummary: "{{count}} · {{bytes}}",
      groups: {
        files: "Files",
        settings: "Settings",
        logs: "Logs",
      },
      sources: {
        sandboxContainer: "Container",
        applicationSupport: "App support",
        preferences: "Registry / preferences",
        logs: "Logs",
        savedState: "Saved state",
        webData: "Web data",
        applicationScripts: "Shortcuts / scripts",
      },
      reasons: {
        candidateChanged: "The item changed after the scan.",
        ownerReappeared: "The application is installed again.",
        applicationRunning: "The application is running.",
        permanentDeleteFailed: "Some files could not be deleted.",
      },
      selected: "{{count}} selected · {{bytes}}",
      deleteSelected: "Delete selected ({{count}})",
      confirmTitle: "Delete leftovers permanently?",
      confirmDescription:
        "{{count}} items ({{bytes}}) will be deleted permanently. This cannot be undone.",
      confirmAction: "Delete permanently",
    },
    errors: {
      unknown: "Something went wrong.",
      cancelled: "The operation was cancelled.",
      invalidInput: "The request was invalid.",
      operationBusy: "Another operation is already running.",
      operationCancelled: "The operation was cancelled.",
      operationFailed: "The operation failed.",
      permissionDenied: "Administrator permission was denied.",
      persistenceFailed: "The result could not be saved.",
      taskJoinFailed: "The background task failed.",
      notImplemented: "This feature is not implemented yet.",
    },
  },
  duplicates: {
    actions: {
      addDrive: "Drives",
      addFolder: "Choose folder…",
      addLocation: "Add location",
      cancelling: "Cancelling…",
      cancelScan: "Cancel scan",
      loadMore: "Load more ({{count}} remaining)",
      rescan: "Rescan",
      scan: "Scan for duplicates",
    },
    cancelledBanner: "The scan was cancelled. Results below are incomplete and cannot be deleted.",
    delete: {
      confirm: "Delete selected",
      deleting: "Deleting…",
      description:
        "Permanently delete {{count}} selected copies and reclaim {{bytes}}. This cannot be undone.",
      safety:
        "Deleted files do not go to the Recycle Bin. Every group keeps at least one copy, but the selected copies are unrecoverable.",
      title: "Delete {{count}} files permanently?",
    },
    directoryGroupSummary:
      "{{count}} duplicate folders · {{files}} files each · {{reclaimable}} reclaimable",
    emptyIdle: {
      title: "Find duplicate files",
      description: "Choose the folders or drives to compare, then start a scan.",
    },
    emptyResult: {
      title: "No duplicates found",
      description: "No identical files of at least {{size}} were found in the selected locations.",
    },
    entry: {
      keepLast: "Each group keeps at least one copy.",
      protected: "This copy is in a protected location.",
      protectedReason: "Copies in protected locations cannot be deleted.",
      reveal: "Show in File Explorer",
    },
    group: {
      clearHint: "Clear this group's selection.",
      kinds: {
        file: "Files",
        directory: "Folders",
      },
      protected: "All protected",
      protectedHint: "Every copy is in a protected location.",
      select: "Select {{count}}",
      selected: "{{count}} selected",
      selectHint: "Select the suggested copies in this group.",
    },
    groupSummary: "{{count}} copies · {{size}} each · {{reclaimable}} reclaimable",
    locations: {
      empty: "Add at least one folder or drive to scan.",
      exclusions: "Prefs exclude {{paths}} paths and {{names}} names.",
      exclusionsNone: "No exclusions configured.",
      modeHints: {
        cleanable: "Copies here can be selected for deletion.",
        protected: "Copies here are kept and never selected.",
      },
      modes: {
        cleanable: "Cleanable",
        protected: "Protected",
      },
      remove: "Remove {{path}}",
      toggleMode: "Toggle protection for {{path}}",
    },
    minimumSize: "Minimum size",
    minimumUnit: "Size unit",
    scanning: {
      stages: {
        analyzing: "Analyzing folders…",
        hashingFiles: "Hashing files…",
        validatingFiles: "Validating files…",
      },
      stats: "{{files}} files · {{read}} read · {{groups}} groups",
      title: "Scanning",
      waiting: "Preparing…",
    },
    selection: {
      bytes: "{{bytes}} reclaimable",
      count: "{{count}} selected",
      incomplete: "Incomplete scan: deletion is disabled.",
    },
    smartSelect: {
      clear: "Clear selection",
      hint: "Select one copy per group and mark the rest for deletion.",
      menuLabel: "Keep which copy?",
      rules: {
        newestModified: "Keep the newest copy",
        oldestModified: "Keep the oldest copy",
        shortestPath: "Keep the copy with the shortest path",
      },
      safety: "Every group keeps at least one copy; protected locations are never selected.",
      select: "Smart select",
    },
    summary: {
      files: "{{count}} duplicate files",
      groups: "{{count}} groups",
      reclaimable: "{{bytes}} reclaimable",
      reclaimableScanning: "{{bytes}} reclaimable so far",
      skipped: "{{count}} skipped",
      truncated: "The result was truncated; only the first groups are listed.",
    },
    toast: {
      cancelFailed: "The scan could not be cancelled.",
      deleted: "Deleted {{count}} files and reclaimed {{bytes}}.",
      deletedPartial: "Deleted {{count}} files ({{bytes}}). {{failed}} could not be deleted.",
      deleteError: "The selected files could not be deleted.",
      deleteFailed: "{{count}} files could not be deleted.",
      folderPickerFailed: "The folder could not be added.",
      openFailed: "The file could not be shown in File Explorer.",
      pageFailed: "More groups could not be loaded.",
      refreshFailed: "The results could not be refreshed.",
      scanCancelled: "Scan cancelled.",
      scanFailed: "The scan failed.",
    },
    units: {
      kb: "KB",
      mb: "MB",
      gb: "GB",
    },
  },
  analysis: {
    scanMode: {
      standard: "Standard",
      fast: "Fast",
      standardHint: "Uses allocated size, matching disk usage.",
      fastHint: "Uses logical size and skips allocation lookups.",
    },
    toolbar: {
      pathLabel: "Folder to analyze",
      pathPlaceholder: "Choose a folder to analyze…",
      browse: "Choose folder…",
      browseTitle: "Choose a folder to analyze",
      scan: "Analyze",
      rescan: "Analyze again",
      cancel: "Cancel",
      cancelling: "Cancelling…",
      refresh: "Refresh cache",
      refreshLabel: "Ignore cached scan results",
      export: "Export…",
      scanModeLabel: "Scan mode",
    },
    stage: {
      analyzing: "Analyzing folder contents",
      validatingFiles: "Validating files",
      hashingFiles: "Hashing large files",
    },
    progress: {
      steps: "{{completed}} of {{total}} steps",
      indeterminate: "Preparing…",
      scanned: "Scanned",
      found: "Found",
      items: "{{count}} items",
    },
    coverage: {
      summary: "{{count}} entries were not counted",
      complete: "All entries were counted",
      elevationHint: "Whether this process can read protected system locations.",
      title: "Scan coverage",
      description: "Some entries could not be counted. Their sizes are missing from this result.",
      permissionDenied: "Permission denied",
      readErrors: "Read errors",
      excluded: "Excluded by policy",
      linkOrMount: "Links and mount points",
      other: "Other",
      countHint: "Counts refer to entries skipped, not their unknown contents.",
      administrator: "Running as administrator",
      administratorHint: "Protected locations were readable during this scan.",
      standardUser: "Running as standard user",
      standardUserHint: "Restart the app as administrator to count protected system locations.",
      unavailable: "Elevation unknown",
    },
    treemap: "Treemap",
    sunburst: "Sunburst",
    treemapLabel: "Treemap of {{path}}",
    sunburstLabel: "Sunburst of {{path}}",
    depthLabel: "Chart depth",
    depth: "{{count}} levels",
    other: "Other",
    remainderBytes: "{{bytes}} in omitted entries",
    totalSummary: "{{size}} · {{count}} entries",
    entryCount: "{{count}} entries",
    folderSpaceSummary: "{{size}} · {{count}} entries",
    folderTruncated: "Showing {{visible}} of {{total}} entries",
    folderFileSummary: "{{count}} files",
    fileCount: "{{count}} files",
    shareOfCurrentFolder: "Of current folder",
    shareOfParentFolder: "Of parent folder",
    emptyFolder: "This folder has no measurable entries.",
    back: "Go up one level",
    home: "Back to the analyzed folder",
    open: "Open",
    reveal: "Show in File Explorer",
    delete: {
      action: "Delete",
      title: "Delete permanently?",
      description: "Permanently deletes these files. This cannot be undone.",
      items: "Entries",
      size: "Total size",
      more: "and {{count}} more",
      protectedWarning:
        "{{count}} selected entries are protected; Windows may refuse to delete them.",
      note: "Files are removed from disk immediately. Review the list before continuing.",
      confirm: "Delete permanently",
      deleting: "Deleting…",
    },
    deleteResult: {
      title: "Deletion finished",
      description: "Review what was removed, failed, or not attempted.",
      removed: "Removed",
      failed: "Failed",
      notAttempted: "Skipped",
      released: "{{size}} removed from the scan result",
      notAttemptedHint: "{{count}} entries were not attempted.",
      rescanHint: "Some paths changed; the folder will be analyzed again.",
      unknownReason: "Unknown reason",
    },
    export: {
      title: "Export analysis",
      description: "Write the current scan to a JSON or Markdown report.",
      depthLabel: "Depth",
      entryLimitLabel: "Entry limit",
      entryLimitAll: "All entries",
      entryLimit: "{{count}} entries",
      formatLabel: "Format",
      formatJson: "JSON",
      formatMarkdown: "Markdown",
      includeFullPaths: "Include full paths",
      includeFullPathsHint: "Reports can contain personal folder names when paths are included.",
      note: "The report reflects the scan snapshot, not live disk usage.",
      saveTitle: "Save analysis report",
      nativeTitle: "Save analysis report",
      cancelled: "The report was not saved.",
      success: "Saved {{count}} entries to {{path}}",
      confirm: "Export…",
      exporting: "Exporting…",
    },
    remainder: {
      title: "Omitted entries",
      description: "Direct children not included in the chart for {{path}}.",
      total: "{{count}} entries · {{size}}",
      loaded: "{{count}} loaded",
      loading: "Loading entries…",
      retry: "Retry",
      empty: "No omitted entries were found.",
      loadMore: "Load more",
    },
    errors: {
      unknown: "Something went wrong.",
      cancelled: "The operation was cancelled.",
      invalidInput: "The request was invalid.",
      busy: "Another operation is already running.",
      operationFailed: "The operation failed.",
      permissionDenied: "Access was denied.",
      persistenceFailed: "The result could not be saved.",
      notImplemented: "This feature is not implemented yet.",
      openFailed: "This entry could not be opened.",
      dialogFailed: "The folder dialog could not be opened.",
    },
    emptyTitle: "Analyze disk usage",
    emptyDescription: "Choose a folder to see which files and subfolders use the most space.",
    cancelled: "Scan cancelled.",
    close: "Close",
  },
  largeFiles: {
    actions: {
      scan: "Scan",
      rescan: "Rescan",
      cancelScan: "Cancel scan",
      cancelling: "Cancelling…",
      deleteSelected: "Delete selected",
    },
    roots: {
      empty: "No folders or drives selected.",
      addDrive: "Add drive",
      noDrives: "No drives found.",
      browse: "Browse…",
      pickTitle: "Choose folders to scan",
      remove: "Remove {{path}}",
    },
    minimumSize: "Minimum size",
    minimumUnit: "Size unit",
    units: {
      mb: "MB",
      gb: "GB",
    },
    scanMode: {
      label: "Scan mode",
      quick: "Quick",
      complete: "Complete",
      quickHint: "Quick skips stored metadata and unreadable folders faster.",
      completeHint: "Complete walks every folder for the most accurate result.",
    },
    scanning: {
      label: "Scanning files",
      title: "Scanning for large files",
      waiting: "Waiting for the first result…",
      scanned: "Scanned",
      found: "Found",
      elapsed: "Elapsed",
      seconds: "{{seconds}}s",
      description: "You can cancel at any time; results found so far are kept.",
    },
    summary: {
      count: "{{files}} files over {{size}}",
      totalSize: "{{bytes}} total",
      truncated: "Showing the first {{shown}} files.",
      returned: "Showing {{shown}} of {{total}} files.",
      skipped: "{{files}} items skipped",
      filtering: "Updating…",
    },
    list: {
      selectAll: "Select all",
      name: "Name",
      location: "Location",
      size: "Size",
      modified: "Modified",
      reveal: "Show in File Explorer",
      delete: "Delete file",
    },
    sort: {
      label: "Sort by",
      keys: {
        size: "Size",
        name: "Name",
        modified: "Modified",
      },
      ascending: "Ascending",
      descending: "Descending",
    },
    selection: {
      count: "{{files}} selected",
      size: "{{bytes}}",
      clear: "Clear selection",
    },
    delete: {
      title: "Delete files permanently?",
      description:
        "These files are removed immediately and cannot be restored from the Recycle Bin.",
      filesLabel: "Files",
      sizeLabel: "Total size",
      note: "This action is permanent and irreversible.",
      previewPaths: "{{first}} and {{count}} more",
      confirm: "Delete permanently",
      deleting: "Deleting…",
    },
    empty: {
      title: "Find the largest files",
      description:
        "Choose the folders or drives to scan, then start a scan to list files above the minimum size.",
      resultTitle: "No large files found",
      resultDescription: "Nothing above {{size}} was found in the scanned folders.",
    },
    notices: {
      cancelled: "Scan cancelled.",
      cancelledWithResults: "Scan cancelled; the previous results are still shown.",
      dismiss: "Dismiss",
    },
    toast: {
      scanComplete: "Found {{files}} files · {{bytes}}",
      deleteComplete: "Deleted {{files}} files · {{bytes}}",
      deletePartial: "Deleted {{files}} files; {{failed}} could not be deleted · {{bytes}}",
      deleteFailed: "{{failed}} files could not be deleted.",
    },
    errors: {
      invalidRoots: "None of the selected folders exist.",
    },
  },
};

export default systools;
