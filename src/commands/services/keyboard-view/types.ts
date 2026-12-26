// DTOs and error discrimination for the keyboard statistics page.
//
// Mirrors `keyboard-view-core/src/models.rs` and `error.rs`. Every field is
// camelCase on the wire; enum values stay kebab-case or the exact renamed form.

export type StatsRange = "today" | "7d" | "month" | "year";
export type KeyboardLayout = "104" | "87" | "60";
export type HeatmapPalette = "theme" | "nebula" | "thermal";

export type KeyboardViewErrorCode =
  "unsupported-platform" | "invalid-input" | "not-found" | "io" | "hook-failed" | "internal";

export type KeyboardViewError = {
  code: KeyboardViewErrorCode;
  message: string;
  detail?: unknown;
};

export type DailyStats = {
  date: string;
  totalKeys: number;
  leftClicks: number;
  rightClicks: number;
  mouseDistance: number;
  scrolls: number;
  keyMap: Record<string, number>;
};

export type StatsSettings = {
  enabled: boolean;
  countKeyRepeat: boolean;
  keyboardLayout: KeyboardLayout;
  heatmapPalette: HeatmapPalette;
};

export type TrendPoint = { key: string; keys: number; clicks: number };
export type CollectionStatus = { hookRunning: boolean; platformSupported: boolean };
export type KeyboardLockStates = { capsLock: boolean; numLock: boolean; scrollLock: boolean };

export type StatsSnapshot = {
  range: StatsRange;
  today: DailyStats;
  period: DailyStats;
  trend: TrendPoint[];
  totalKeys: number;
  settings: StatsSettings;
  collection: CollectionStatus;
  lockStates: KeyboardLockStates;
};

const KEYBOARD_VIEW_ERROR_CODES = new Set<string>([
  "unsupported-platform",
  "invalid-input",
  "not-found",
  "io",
  "hook-failed",
  "internal",
]);

/** Narrow a rejected command to the engine's error type. */
export function isKeyboardViewError(error: unknown): error is KeyboardViewError {
  if (typeof error !== "object" || error === null) return false;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" && KEYBOARD_VIEW_ERROR_CODES.has(code);
}
