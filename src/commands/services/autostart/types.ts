// DTOs and error discrimination for the startup section.
//
// Mirrors `src-tauri/src/config/autostart.rs` and
// `src-tauri/src/autostart/models.rs`. Every field is camelCase on the wire;
// the state constants stay lowercase strings.

export type AutostartConfig = {
  launchAtLogin: boolean;
  runAsAdmin: boolean;
  modules: {
    clash: boolean;
    frp: boolean;
    mail: boolean;
    codeg: boolean;
    plugins: string[];
  };
};

export type AutostartReason =
  | "clash-missing"
  | "clash-no-config"
  | "frp-no-runtime"
  | "frp-unreadable"
  | "mail-no-accounts"
  | "mail-unavailable"
  | "plugins-none-enabled"
  | "codeg-not-installed";

export type AutostartModule = "clash" | "frp" | "mail" | "plugins" | "codeg";
export type AutostartEntryStatus = "started" | "skipped" | "failed";
export type AutostartTrigger = "startup" | "manual";
export type AutostartExpected = "none" | "run" | "task";

export type ModuleState = { available: boolean; reason: AutostartReason | null };

export type AutostartStatus = {
  isAdmin: boolean;
  devBuild: boolean;
  /** A startup run is scheduled (including its delay) or already in progress. */
  running: boolean;
  system: {
    runRegistered: boolean;
    runExists: boolean;
    taskRegistered: boolean;
    taskExists: boolean;
    expected: AutostartExpected;
    pending: boolean;
  };
  availability: Record<AutostartModule, ModuleState>;
  plugins: { id: string; name: string; version: string }[];
  lastRun: AutostartRunRecord | null;
};

export type AutostartEntry = {
  module: AutostartModule;
  status: AutostartEntryStatus;
  detail: string | null;
};

export type AutostartRunRecord = {
  startedAt: string;
  finishedAt: string;
  trigger: AutostartTrigger;
  entries: AutostartEntry[];
};

export type AutostartView = { config: AutostartConfig; status: AutostartStatus };

export type AutostartErrorCode =
  "invalid-input" | "config" | "busy" | "cancelled" | "not-supported" | "internal";

export type AutostartActionError = AutostartErrorCode | "unknown";
export type AutostartError = { code: AutostartErrorCode; message: string };

const ERROR_CODES: readonly AutostartErrorCode[] = [
  "invalid-input",
  "config",
  "busy",
  "cancelled",
  "not-supported",
  "internal",
];

/** Whether a rejected call carries an `AutostartError` payload. */
export function isAutostartError(error: unknown): error is AutostartError {
  if (typeof error !== "object" || error === null) return false;
  const value = error as { code?: unknown; message?: unknown };
  return (
    typeof value.code === "string" &&
    (ERROR_CODES as readonly string[]).includes(value.code) &&
    typeof value.message === "string"
  );
}

/** The i18n key for an error code, with `unknown` as the fallback. */
export function autostartErrorKey(code: AutostartActionError): string {
  return `autostart.error.${code}`;
}
