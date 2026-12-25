import { invokeCommand } from "../../base";
import type {
  AppsView,
  Bounds,
  BrowserCredentialInput,
  BrowserCredentialView,
  ClearDataReport,
  CsvImportReport,
  Link,
  LinksFile,
  LocalApp,
} from "./types";

/**
 * The browser page's child webviews.
 *
 * A tab's page is an OS-level webview, so addressing it, moving it and reading
 * its address all go through the backend. A blank tab has no webview: `open`
 * is only called on its first real navigation, and `close` on a blank tab is a
 * no-op.
 */

/** Creates a tab's webview on its first navigation, at `bounds`. */
export function open(args: {
  window: string;
  document: string;
  run: string;
  tabId: string;
  url: string;
  bounds: Bounds;
}): Promise<void> {
  return invokeCommand("browser_open", args);
}

/** Navigates an existing tab through the backend's navigation gate. */
export function navigate(tabId: string, url: string): Promise<void> {
  return invokeCommand("browser_navigate", { tabId, url });
}

/** Moves and resizes a tab's webview onto its placeholder. */
export function setBounds(tabId: string, bounds: Bounds): Promise<void> {
  return invokeCommand("browser_set_bounds", { tabId, bounds });
}

/** Shows the active tab's webview and hides the others; never destroys one. */
export function setVisible(tabId: string, visible: boolean): Promise<void> {
  return invokeCommand("browser_set_visible", { tabId, visible });
}

/** Walks a tab back through its history. */
export function back(tabId: string): Promise<void> {
  return invokeCommand("browser_back", { tabId });
}

/** Walks a tab forward through its history. */
export function forward(tabId: string): Promise<void> {
  return invokeCommand("browser_forward", { tabId });
}

/** Reloads a tab's page. */
export function reload(tabId: string): Promise<void> {
  return invokeCommand("browser_reload", { tabId });
}

/** Opens a tab's inspector; the page only offers it in development builds. */
export function devtools(tabId: string): Promise<void> {
  return invokeCommand("browser_devtools", { tabId });
}

/** The address a tab is on right now, polled by the address bar. */
export function currentUrl(tabId: string): Promise<string> {
  return invokeCommand("browser_current_url", { tabId });
}

/** Closes one tab's webview. */
export function close(tabId: string): Promise<void> {
  return invokeCommand("browser_close", { tabId });
}

/** Closes every tab webview opened by the calling document. */
export function closeAll(document: string): Promise<void> {
  return invokeCommand("browser_close_all", { document });
}

/** Requests a browsing-data clear; read `requested` before promising anything. */
export function clearData(): Promise<ClearDataReport> {
  return invokeCommand("browser_clear_data", {});
}

/** The saved bookmarks. */
export function linksList(): Promise<LinksFile> {
  return invokeCommand("browser_links_list", {});
}

/** Replaces the saved bookmarks; a successful write emits `links-changed`. */
export function linksSave(links: Link[]): Promise<LinksFile> {
  return invokeCommand("browser_links_save", { links });
}

/** Removes one bookmark; a successful write emits `links-changed`. */
export function linksRemove(id: string): Promise<LinksFile> {
  return invokeCommand("browser_links_remove", { id });
}

/** The saved local apps, each with its `available` flag. */
export function appsList(): Promise<AppsView> {
  return invokeCommand("browser_apps_list", {});
}

/** Adds or updates one local app; a successful write emits `apps-changed`. */
export function appsSave(app: LocalApp): Promise<AppsView> {
  return invokeCommand("browser_apps_save", { app });
}

/** Removes one local app; a successful write emits `apps-changed`. */
export function appsRemove(id: string): Promise<AppsView> {
  return invokeCommand("browser_apps_remove", { id });
}

/** Starts one local app. */
export function appsLaunch(id: string): Promise<void> {
  return invokeCommand("browser_apps_launch", { id });
}

/** The website accounts saved for one exact origin. */
export function listCredentials(origin: string): Promise<BrowserCredentialView[]> {
  return invokeCommand("browser_credentials_list", { origin });
}

/** Creates or updates one website account. */
export function saveCredential(input: BrowserCredentialInput): Promise<BrowserCredentialView> {
  return invokeCommand("browser_credential_save", { input });
}

/** Removes one website account by its entry id. */
export function removeCredential(id: string): Promise<void> {
  return invokeCommand("browser_credential_remove", { id });
}

/** Fills a tab's login form from one saved account. */
export function fillCredential(tabId: string, credentialId: string): Promise<void> {
  return invokeCommand("browser_credential_fill", { tabId, credentialId });
}

/** Imports website accounts from a browser CSV export. */
export function importCredentialsCsv(path: string): Promise<CsvImportReport> {
  return invokeCommand("browser_credentials_import_csv", { path });
}

export {
  BROWSER_APPS_CHANGED,
  BROWSER_CREDENTIALS_CHANGED,
  BROWSER_LINKS_CHANGED,
  browserErrorKey,
  isBrowserError,
} from "./types";
