import { terminalGetSettings, terminalSaveSettings } from "@/commands/services/terminal";
import type { TerminalAppearancePrefs, TerminalSettings } from "@/commands/services/terminal/types";

export const LEGACY_TERMINAL_PREFS_KEY = "local-terminal-prefs";

/** Global defaults; mirrors `TerminalAppearancePrefs::default()` in Rust. */
export const DEFAULT_TERMINAL_APPEARANCE: TerminalAppearancePrefs = {
  fontFamily: "Consolas",
  fallbackFontFamily: "",
  fontSize: 14,
  lineHeight: 1,
  columnWidth: 1,
  fontWeight: 400,
  fontWeightBold: 700,
  tabStopWidth: 4,
  autoWrap: true,
  highlightCurrentLine: true,
};

const MIN_FONT_SIZE = 6;
const MAX_FONT_SIZE = 72;
const MIN_TAB_STOP_WIDTH = 1;
const MAX_TAB_STOP_WIDTH = 16;

/**
 * The picker stores a single family name; earlier builds stored a whole CSS
 * stack, so collapse a legacy value to its leading family.
 */
function legacyFontFamily(value: unknown): string {
  if (typeof value !== "string") return DEFAULT_TERMINAL_APPEARANCE.fontFamily;
  const first = value
    .split(",")[0]
    .trim()
    .replace(/^["']|["']$/g, "");
  return first || DEFAULT_TERMINAL_APPEARANCE.fontFamily;
}

function legacyNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function legacyBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function legacyStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/**
 * One-shot migration: reads legacy `local-terminal-prefs` from localStorage,
 * merges into `settings.appearance`, and returns `{ settings, migrated }`.
 * Caller persists via `terminalSaveSettings` and calls `clearLegacyTerminalPrefs`.
 */
export function migrateLegacyTerminalPrefs(settings: TerminalSettings): {
  settings: TerminalSettings;
  migrated: boolean;
} {
  const raw = legacyStorage()?.getItem(LEGACY_TERMINAL_PREFS_KEY) ?? null;
  if (!raw) return { settings, migrated: false };

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { settings, migrated: false };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { settings, migrated: false };
  }
  const legacy = parsed as Record<string, unknown>;
  const defaults = DEFAULT_TERMINAL_APPEARANCE;
  const appearance: TerminalAppearancePrefs = {
    ...settings.appearance,
    fontFamily: legacyFontFamily(legacy.fontFamily),
    fontSize: Math.round(
      legacyNumber(legacy.fontSize, MIN_FONT_SIZE, MAX_FONT_SIZE, defaults.fontSize)
    ),
    tabStopWidth: Math.round(
      legacyNumber(
        legacy.tabStopWidth,
        MIN_TAB_STOP_WIDTH,
        MAX_TAB_STOP_WIDTH,
        defaults.tabStopWidth
      )
    ),
    autoWrap: legacyBoolean(legacy.autoWrap, defaults.autoWrap),
    highlightCurrentLine: legacyBoolean(legacy.highlightCurrentLine, defaults.highlightCurrentLine),
  };
  return { settings: { ...settings, appearance }, migrated: true };
}

/** Removes the legacy localStorage key after a successful migration. */
export function clearLegacyTerminalPrefs(): void {
  try {
    legacyStorage()?.removeItem(LEGACY_TERMINAL_PREFS_KEY);
  } catch {
    // Storage unavailable: nothing to clear.
  }
}

/** terminalGetSettings -> migrateLegacyTerminalPrefs -> if migrated, save + clear legacy key. */
export async function loadTerminalSettingsOnce(): Promise<TerminalSettings> {
  const settings = await terminalGetSettings();
  const { settings: merged, migrated } = migrateLegacyTerminalPrefs(settings);
  if (!migrated) return merged;
  try {
    const saved = await terminalSaveSettings(merged);
    clearLegacyTerminalPrefs();
    return saved;
  } catch {
    // Keep the legacy key so a later load retries the migration.
    return merged;
  }
}
