import { emitTo } from "@tauri-apps/api/event";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { createWindow, showWindow } from "@/lib/window";

/**
 * The vault is a single reusable window, like the system tools window. Its
 * label is fixed so the window-side session in `vault-core` can be bound to it
 * and ended when the window is destroyed.
 */
export const VAULT_WINDOW_LABEL = "vault";
export const VAULT_WINDOW_PATH = "/vault-window";

/**
 * Tells an already-open vault window which entry to scroll to and highlight.
 * The frontend has no cross-window navigation API, so the entry id travels as
 * an event; the first open carries it in the query string instead.
 */
export const VAULT_FOCUS_EVENT = "vault-focus-entry";

/**
 * Opens the vault window, creating it the first time. When it is already on
 * screen it is focused and, with an `entryId`, told to highlight that entry.
 */
export async function openVaultWindow(entryId?: string): Promise<void> {
  const existing = await WebviewWindow.getByLabel(VAULT_WINDOW_LABEL);
  if (existing) {
    await showWindow(VAULT_WINDOW_LABEL);
    if (entryId) await emitTo(VAULT_WINDOW_LABEL, VAULT_FOCUS_EVENT, entryId);
    return;
  }

  await createWindow(VAULT_WINDOW_LABEL, {
    title: "Vault",
    url: entryId ? `${VAULT_WINDOW_PATH}?focus=${encodeURIComponent(entryId)}` : VAULT_WINDOW_PATH,
    width: 900,
    height: 720,
    minWidth: 640,
    minHeight: 480,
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
