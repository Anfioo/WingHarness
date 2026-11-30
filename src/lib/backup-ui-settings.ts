// The WebView2 preferences a backup carries, and the one-shot write-back a
// restore performs at startup.
//
// Only localStorage values are exported: copying WebView2's LevelDB profile
// would carry far more than the user asked for, and these keys are the whole of
// the UI state that lives in the webview. `applyRestoredUiSettings` runs before
// the first render so the restored theme and language are the ones the window
// paints with.

/** The whitelist of localStorage keys a backup exports. */
export const BACKUP_UI_SETTING_KEYS = [
  "tauri-ui-theme",
  "tauri-ui-theme-preset",
  "i18nextLng",
  "global-shortcut-show-main",
  "editor-prefs",
  "local-terminal-prefs",
  "scoop-page-prefs",
  "moin.sort",
  "claude-chat-model",
  "claude-chat-permission",
] as const;

/**
 * Read the whitelisted keys that are present. Missing keys are omitted rather
 * than written as empty strings, so a restore does not clear a preference this
 * machine set.
 */
export function collectBackupUiSettings(): Record<string, string> {
  const settings: Record<string, string> = {};
  for (const key of BACKUP_UI_SETTING_KEYS) {
    const value = window.localStorage.getItem(key);
    if (value !== null) settings[key] = value;
  }
  return settings;
}

/**
 * Apply the UI settings a restore brought back, once, before the first render.
 * The backend hands the values over and deletes its file, so a second start
 * finds nothing.
 *
 * A0 freezes the bootstrap call site; F3 fills in the write-back and the
 * theme/language refresh.
 */
export async function applyRestoredUiSettings(): Promise<void> {
  // TODO(backup F3): take `backupTakeUiSettings()` and write each value into
  // localStorage, then refresh the theme and language before the app renders.
  await Promise.resolve();
}
