// The WebView2 preferences a backup carries, and the one-shot write-back a
// restore performs at startup.
//
// Only localStorage values are exported: copying WebView2's LevelDB profile
// would carry far more than the user asked for, and these keys are the whole of
// the UI state that lives in the webview. `applyRestoredUiSettings` runs before
// the first render so the restored theme and language are the ones the window
// paints with.

import { backupTakeUiSettings, terminalGetSettings, terminalSaveSettings } from "@/commands";
import { LEGACY_TERMINAL_PREFS_KEY, migrateLegacyTerminalPrefs } from "@/lib/terminal/settings";

/** The whitelist of localStorage keys a backup exports. */
export const BACKUP_UI_SETTING_KEYS = [
  "tauri-ui-theme",
  "tauri-ui-theme-preset",
  "i18nextLng",
  "global-shortcut-show-main",
  "editor-prefs",
  "scoop-page-prefs",
  "moin.sort",
  "claude-chat-model",
  "claude-chat-permission",
] as const;

const WHITELIST: ReadonlySet<string> = new Set(BACKUP_UI_SETTING_KEYS);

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
 * Only whitelisted keys are written, even if the file holds more. A failure
 * logs instead of throwing: the bootstrap must still render with the defaults
 * rather than leave the window blank.
 */
export async function applyRestoredUiSettings(): Promise<void> {
  try {
    const settings = await backupTakeUiSettings();
    if (!settings) return;
    for (const key of Object.keys(settings)) {
      if (!WHITELIST.has(key)) continue;
      const value = settings[key];
      if (typeof value === "string") window.localStorage.setItem(key, value);
    }
    // Older archives kept terminal appearance in the UI bundle. Import it
    // directly into terminal.json without reintroducing the retired storage key.
    const legacy = settings[LEGACY_TERMINAL_PREFS_KEY];
    if (legacy) {
      const result = migrateLegacyTerminalPrefs(await terminalGetSettings(), legacy);
      if (result.migrated) await terminalSaveSettings(result.settings);
    }
  } catch (error) {
    console.error("Failed to apply restored UI settings:", error);
  }
}
