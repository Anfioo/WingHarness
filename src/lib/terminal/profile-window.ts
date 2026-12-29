import { emitTo } from "@tauri-apps/api/event";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { createWindow, showWindow } from "@/lib/window";

/**
 * The profile editor is a single reusable window: opening another profile
 * while it is up focuses it and sends the new id as an event.
 */
export const TERMINAL_PROFILE_WINDOW_LABEL = "terminal-profile";
export const TERMINAL_PROFILE_WINDOW_PATH = "/terminal-profile-window";
export const TERMINAL_PROFILE_FOCUS_EVENT = "terminal-profile-focus";

/** The profile id in the window URL's `?id=`. */
export function profileIdFromSearch(search: string): string {
  return new URLSearchParams(search).get("id") ?? "";
}

export async function openTerminalProfileWindow(profileId: string): Promise<void> {
  if (!profileId) return;
  const existing = await WebviewWindow.getByLabel(TERMINAL_PROFILE_WINDOW_LABEL);
  if (existing) {
    await showWindow(TERMINAL_PROFILE_WINDOW_LABEL);
    await emitTo(TERMINAL_PROFILE_WINDOW_LABEL, TERMINAL_PROFILE_FOCUS_EVENT, profileId);
    return;
  }

  await createWindow(TERMINAL_PROFILE_WINDOW_LABEL, {
    title: "Terminal profile",
    url: `${TERMINAL_PROFILE_WINDOW_PATH}?id=${encodeURIComponent(profileId)}`,
    width: 820,
    height: 760,
    minWidth: 640,
    minHeight: 600,
    center: true,
    resizable: true,
    maximizable: true,
    minimizable: true,
    decorations: false,
    transparent: true,
    shadow: false,
  });
}
