import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { createWindow, showWindow } from "@/lib/window";

/**
 * The backup window is created on demand from the settings page, or by the
 * backend in restore mode. Its label is fixed so both paths address the same
 * window.
 */
export const BACKUP_WINDOW_LABEL = "backup";
export const BACKUP_WINDOW_PATH = "/backup-window";

/**
 * Opens the backup window, creating it the first time. When it is already on
 * screen it is focused instead of duplicated.
 */
export async function openBackupWindow(): Promise<void> {
  const existing = await WebviewWindow.getByLabel(BACKUP_WINDOW_LABEL);
  if (existing) {
    await showWindow(BACKUP_WINDOW_LABEL);
    return;
  }

  await createWindow(BACKUP_WINDOW_LABEL, {
    title: "Backup",
    url: BACKUP_WINDOW_PATH,
    width: 980,
    height: 720,
    minWidth: 760,
    minHeight: 560,
    center: true,
    resizable: true,
    maximizable: true,
    minimizable: true,
    // Every window of this app draws its own frame (`WindowFrame` + `TitleBar`),
    // so the native one has to stay off or the bars would stack.
    decorations: false,
    transparent: true,
    shadow: false,
  });
}
