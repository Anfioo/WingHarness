import { currentMonitor, getCurrentWindow } from "@tauri-apps/api/window";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { createWindow } from "@/lib/window";

/**
 * The standalone window that hosts the saved website accounts panel.
 *
 * It is created on demand from the browser page and destroyed when it closes,
 * so it never takes part in window-state restoration (see the denylist in
 * `src-tauri/src/lib.rs`). Its label is fixed because the capability and the
 * page that closes it both address it by name.
 */
export const BROWSER_CREDENTIALS_WINDOW_LABEL = "browser-credentials";
export const BROWSER_CREDENTIALS_WINDOW_PATH = "/browser-credentials";

/** Default width of the popup, matching the old popover. */
export const BROWSER_CREDENTIALS_WIDTH = 352;
/** Width while the create / edit account dialog is open. */
export const BROWSER_CREDENTIALS_DIALOG_WIDTH = 480;
/** Initial height before the page measures its content. */
export const BROWSER_CREDENTIALS_INITIAL_HEIGHT = 288;
export const BROWSER_CREDENTIALS_MIN_HEIGHT = 96;
export const BROWSER_CREDENTIALS_MAX_HEIGHT = 720;
/** Gap between the toolbar button and the popup, in logical pixels. */
export const BROWSER_CREDENTIALS_GAP = 4;
/** Vertical room left around a dialog so it is not flush with the window edge. */
export const BROWSER_CREDENTIALS_DIALOG_MARGIN = 16;

/** Emitted to `main` when the popup closed itself (blur, Escape or fill). */
export const BROWSER_CREDENTIALS_CLOSED_EVENT = "browser-credentials:closed";
/** Emitted to `main` after a fill was injected, so the main window can toast. */
export const BROWSER_CREDENTIALS_FILLED_EVENT = "browser-credentials:filled";

/** The toolbar button's rectangle, in the main window's logical CSS pixels. */
export type CredentialsAnchor = {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
};

export type LogicalPoint = { x: number; y: number };

/** A rectangle in physical screen pixels, as Tauri reports monitors. */
export type PhysicalRect = { x: number; y: number; width: number; height: number };

export type CredentialsWindowPositionInput = {
  anchor: CredentialsAnchor;
  /** The main window's outer position, in physical pixels. */
  windowPosition: { x: number; y: number };
  scaleFactor: number;
  width: number;
  height: number;
  /** The monitor the main window is on, used to keep the popup on screen. */
  monitor?: PhysicalRect;
  gap?: number;
};

/**
 * Where the popup sits on screen: its right edge aligned with the toolbar key
 * button's right edge, its top just under the button. All inputs are converted
 * to logical pixels and the result is clamped to the monitor when one is given.
 */
export function computeCredentialsWindowPosition({
  anchor,
  windowPosition,
  scaleFactor,
  width,
  height,
  monitor,
  gap = BROWSER_CREDENTIALS_GAP,
}: CredentialsWindowPositionInput): LogicalPoint {
  const scale = scaleFactor > 0 ? scaleFactor : 1;
  const windowLeft = windowPosition.x / scale;
  const windowTop = windowPosition.y / scale;

  let x = windowLeft + anchor.right - width;
  let y = windowTop + anchor.bottom + gap;

  if (monitor) {
    const monitorLeft = monitor.x / scale;
    const monitorTop = monitor.y / scale;
    const monitorWidth = monitor.width / scale;
    const monitorHeight = monitor.height / scale;
    x = Math.min(
      Math.max(x, monitorLeft),
      Math.max(monitorLeft, monitorLeft + monitorWidth - width)
    );
    y = Math.min(
      Math.max(y, monitorTop),
      Math.max(monitorTop, monitorTop + monitorHeight - height)
    );
  }

  return { x: Math.round(x), y: Math.round(y) };
}

export type CredentialsWindowQueryInput = {
  tabId: string;
  origin: string;
  insecure: boolean;
};

/**
 * The popup's query string. Only the tab id, the origin and the insecure flag
 * travel here — never an account name or password.
 */
export function buildCredentialsWindowQuery({
  tabId,
  origin,
  insecure,
}: CredentialsWindowQueryInput): string {
  const params = new URLSearchParams();
  params.set("tab", tabId);
  params.set("origin", origin);
  if (insecure) params.set("insecure", "1");
  return params.toString();
}

export type CredentialsWindowQuery = {
  tabId: string;
  origin: string | null;
  insecure: boolean;
};

function parseHttpOrigin(raw: string): string | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    // The caller sends the normalized origin, so anything else is refused.
    return parsed.origin === raw ? parsed.origin : null;
  } catch {
    return null;
  }
}

/** Reads and validates the popup's query string. */
export function parseCredentialsWindowQuery(search: string): CredentialsWindowQuery {
  const params = new URLSearchParams(search);
  const rawTab = params.get("tab") ?? "";
  const tabId = /^[a-z0-9]{8}$/.test(rawTab) ? rawTab : "";
  const rawOrigin = params.get("origin") ?? "";
  const origin = parseHttpOrigin(rawOrigin);
  const insecure =
    origin !== null && (params.get("insecure") === "1" || origin.startsWith("http://"));
  return { tabId, origin, insecure };
}

export type OpenBrowserCredentialsWindowArgs = {
  tabId: string;
  origin: string;
  insecure: boolean;
  anchor: CredentialsAnchor;
};

/**
 * Opens the saved-accounts popup under the toolbar's key button, or focuses it
 * when it is already open.
 */
export async function openBrowserCredentialsWindow({
  tabId,
  origin,
  insecure,
  anchor,
}: OpenBrowserCredentialsWindowArgs): Promise<void> {
  const existing = await WebviewWindow.getByLabel(BROWSER_CREDENTIALS_WINDOW_LABEL);
  if (existing) {
    await existing.show();
    await existing.setFocus();
    return;
  }

  const current = getCurrentWindow();
  const [position, scaleFactor, monitor] = await Promise.all([
    current.outerPosition(),
    current.scaleFactor(),
    currentMonitor().catch(() => null),
  ]);

  const height = BROWSER_CREDENTIALS_INITIAL_HEIGHT;
  const { x, y } = computeCredentialsWindowPosition({
    anchor,
    windowPosition: { x: position.x, y: position.y },
    scaleFactor,
    width: BROWSER_CREDENTIALS_WIDTH,
    height,
    monitor: monitor
      ? {
          x: monitor.position.x,
          y: monitor.position.y,
          width: monitor.size.width,
          height: monitor.size.height,
        }
      : undefined,
  });

  const query = buildCredentialsWindowQuery({ tabId, origin, insecure });
  await createWindow(BROWSER_CREDENTIALS_WINDOW_LABEL, {
    title: "Saved passwords",
    url: `${BROWSER_CREDENTIALS_WINDOW_PATH}?${query}`,
    x,
    y,
    width: BROWSER_CREDENTIALS_WIDTH,
    height,
    resizable: false,
    maximizable: false,
    minimizable: false,
    closable: false,
    decorations: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    shadow: false,
  });
}

/** Destroys the popup when it exists; a no-op otherwise. */
export async function closeBrowserCredentialsWindow(): Promise<void> {
  const existing = await WebviewWindow.getByLabel(BROWSER_CREDENTIALS_WINDOW_LABEL);
  if (!existing) return;
  try {
    await existing.destroy();
  } catch (error) {
    console.error("Failed to close the browser credentials window:", error);
  }
}

/** Whether the popup window currently exists. */
export async function isBrowserCredentialsWindowOpen(): Promise<boolean> {
  return (await WebviewWindow.getByLabel(BROWSER_CREDENTIALS_WINDOW_LABEL)) != null;
}
