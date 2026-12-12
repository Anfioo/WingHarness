/**
 * The browser page's commands and the data they move.
 *
 * A browser tab is a native child webview rather than a DOM node, so the page
 * drives it through commands. These types mirror the Rust DTOs field for field
 * (`camelCase` on the wire).
 */

/** Where a tab's webview sits, in logical pixels relative to the window. */
export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** One bookmark, stored in `<data dir>/browser/links.json`. */
export interface Link {
  id: string;
  url: string;
  label: string;
  /** Unix seconds; the list is kept in this order. */
  createdAt: number;
}

/**
 * The bookmark file. `recovered` says the original could not be read and was
 * set aside as a `.bak`, so the list below is the empty recovery rather than
 * what was saved.
 */
export interface LinksFile {
  version: number;
  links: Link[];
  recovered: boolean;
}

/** One local app, stored in `<data dir>/browser/apps.json`. */
export interface LocalApp {
  id: string;
  label: string;
  /** Absolute path to an `.exe` or `.lnk`. */
  path: string;
  args: string | null;
  workdir: string | null;
  icon: string | null;
}

/** An app plus whether its path still exists on this machine. */
export interface AppView {
  app: LocalApp;
  available: boolean;
}

/** The app file; `recovered` means the same as in {@link LinksFile}. */
export interface AppsView {
  version: number;
  apps: AppView[];
  recovered: boolean;
}

/**
 * One website account in the vault, as the credentials panel receives it.
 *
 * The password never leaves the backend; `origin` is the exact match key.
 */
export interface BrowserCredentialView {
  id: string;
  origin: string;
  username: string | null;
  label: string;
  /** Unix milliseconds. */
  updatedAt: number;
}

/** One website account as the panel saves it. */
export interface BrowserCredentialInput {
  id?: string | null;
  origin: string;
  username: string;
  label: string;
  /** Required on create; null keeps the stored password on edit. */
  password: string | null;
}

/** What one CSV import did, counted per outcome. */
export interface CsvImportReport {
  total: number;
  imported: number;
  alreadyPresent: number;
  duplicateInFile: number;
  invalidUrl: number;
  invalidRow: number;
  truncated: boolean;
}

/**
 * What a browsing-data clear could do. Clearing is asynchronous, so `pending`
 * is the normal answer and the UI must not claim the data is already gone.
 */
export interface ClearDataReport {
  requested: boolean;
  pending: boolean;
  removedDirectory: boolean;
}

export type BrowserErrorCode =
  | "not-found"
  | "invalid-input"
  | "blocked-navigation"
  | "unsupported-version"
  | "app-missing"
  | "spawn-failed"
  | "webview-unavailable"
  | "vault-locked"
  | "origin-mismatch"
  | "internal";

/** A rejected command, serialized into the `Err` string and parsed back here. */
export interface BrowserError {
  code: BrowserErrorCode;
  message: string;
  detail?: string | null;
}

const BROWSER_ERROR_CODES = new Set<string>([
  "not-found",
  "invalid-input",
  "blocked-navigation",
  "unsupported-version",
  "app-missing",
  "spawn-failed",
  "webview-unavailable",
  "vault-locked",
  "origin-mismatch",
  "internal",
]);

/** The i18n key `browser.error.*` for each code. */
const BROWSER_ERROR_KEYS: Record<BrowserErrorCode, string> = {
  "not-found": "notFound",
  "invalid-input": "invalidInput",
  "blocked-navigation": "blockedNavigation",
  "unsupported-version": "unsupportedVersion",
  "app-missing": "appMissing",
  "spawn-failed": "spawnFailed",
  "webview-unavailable": "webviewUnavailable",
  "vault-locked": "vaultLocked",
  "origin-mismatch": "originMismatch",
  internal: "internal",
};

/** The event a bookmark write announces, with `{ links: Link[] }`. */
export const BROWSER_LINKS_CHANGED = "browser:links-changed";

/** The event a local-app write announces, with `{ apps: AppView[] }`. */
export const BROWSER_APPS_CHANGED = "browser:apps-changed";

/** The event a credential write announces, with `{ origins: string[] }`. */
export const BROWSER_CREDENTIALS_CHANGED = "browser:credentials-changed";

/**
 * Whether a rejected command carries a structured browser error.
 *
 * Commands answer with a string, so a structured failure arrives as JSON in
 * that string; a plain message does not parse and is not a browser error.
 */
export function isBrowserError(value: unknown): value is BrowserError {
  const parsed = typeof value === "string" ? tryParse(value) : value;
  if (typeof parsed !== "object" || parsed === null) return false;
  const code = (parsed as { code?: unknown }).code;
  return typeof code === "string" && BROWSER_ERROR_CODES.has(code);
}

function tryParse(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}

/** The i18n key (`browser.error.*`) a code should be shown as. */
export function browserErrorKey(code: string): string {
  if (!BROWSER_ERROR_CODES.has(code)) return "browser.error.internal";
  return `browser.error.${BROWSER_ERROR_KEYS[code as BrowserErrorCode]}`;
}
