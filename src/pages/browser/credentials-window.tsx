import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { emitTo } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { toast } from "sonner";
import type { BrowserCredentialInput, BrowserCredentialView } from "@/commands";
import { CredentialDialog } from "@/components/browser/credential-dialog";
import { CredentialsPanelBody } from "@/components/browser/credentials-panel";
import { ThemeProvider } from "@/components/theme-provider";
import { Toaster } from "@/components/ui/sonner";
import { VaultUnlockDialog } from "@/components/vault/vault-unlock-dialog";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { browserErrorKeyOf, useBrowserCredentials } from "@/hooks/use-browser-credentials";
import { requestVaultUnlock } from "@/hooks/use-vault-unlock";
import {
  BROWSER_CREDENTIALS_CLOSED_EVENT,
  BROWSER_CREDENTIALS_DIALOG_MARGIN,
  BROWSER_CREDENTIALS_DIALOG_WIDTH,
  BROWSER_CREDENTIALS_FILLED_EVENT,
  BROWSER_CREDENTIALS_MAX_HEIGHT,
  BROWSER_CREDENTIALS_MIN_HEIGHT,
  BROWSER_CREDENTIALS_WIDTH,
  parseCredentialsWindowQuery,
} from "@/lib/browser-credentials-window";
import { useRouter } from "@/lib/router";
import { openVaultWindow } from "@/lib/vault-window";

/** The card's 1px border on each side, which a content measurement omits. */
const CARD_BORDER = 2;
/** The account dialog needs room for its fields without scrolling the window. */
const WIDE_DIALOG_MIN_HEIGHT = 448;
/** The delete confirmation is short, but still needs a little breathing room. */
const SHORT_DIALOG_MIN_HEIGHT = 180;

type CredentialDialogState = { mode: "create" } | { mode: "edit"; entry: BrowserCredentialView };

type DialogMetrics = { open: boolean; wide: boolean; height: number };

const CLOSED_DIALOGS: DialogMetrics = { open: false, wide: false, height: 0 };

/** The open dialogs inside this window, measured in layout pixels. */
function measureDialogs(): DialogMetrics {
  const nodes = document.querySelectorAll<HTMLElement>(
    '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]'
  );
  let open = false;
  let wide = false;
  let height = 0;
  for (const node of nodes) {
    open = true;
    if (node.getAttribute("data-slot") === "dialog-content") wide = true;
    height = Math.max(height, node.offsetHeight);
  }
  return { open, wide, height };
}

/**
 * The standalone saved-passwords window opened from the browser toolbar.
 *
 * It owns the account dialog, the vault unlock dialog and the delete
 * confirmation, so the native browser page never has to be hidden behind a DOM
 * overlay. The window sizes itself to the panel and grows while a dialog is
 * open; it closes on Escape, on losing focus and after a successful fill.
 */
export default function CredentialsWindow() {
  return (
    <ThemeProvider defaultTheme="system" storageKey="tauri-ui-theme">
      <CredentialsWindowContent />
      <Toaster />
    </ThemeProvider>
  );
}

function CredentialsWindowContent() {
  const { t } = useAppTranslation();
  const { search } = useRouter();
  const { tabId, origin, insecure } = useMemo(() => parseCredentialsWindowQuery(search), [search]);
  const credentials = useBrowserCredentials(origin);

  const [credentialDialog, setCredentialDialog] = useState<CredentialDialogState | null>(null);
  const [credentialError, setCredentialError] = useState<string | null>(null);
  const [contentHeight, setContentHeight] = useState(0);
  const [dialogs, setDialogs] = useState<DialogMetrics>(CLOSED_DIALOGS);
  const contentRef = useRef<HTMLDivElement>(null);
  const appliedSize = useRef<{ width: number; height: number } | null>(null);
  const closing = useRef(false);

  const closeWindow = useCallback(async (filled = false) => {
    if (closing.current) return;
    closing.current = true;
    try {
      if (filled) await emitTo("main", BROWSER_CREDENTIALS_FILLED_EVENT);
      await emitTo("main", BROWSER_CREDENTIALS_CLOSED_EVENT);
    } catch (error) {
      console.error("Failed to notify the main window that the credentials window closed:", error);
    }
    try {
      await getCurrentWindow().destroy();
    } catch (error) {
      console.error("Failed to destroy the browser credentials window:", error);
      closing.current = false;
    }
  }, []);

  // Measure the panel body so the window hugs its content.
  useEffect(() => {
    const node = contentRef.current;
    if (!node) return;
    const update = () => setContentHeight(Math.ceil(node.offsetHeight));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  // A dialog rendered in a portal changes the window size requirements without
  // touching the panel body, so watch the document for open dialogs as well.
  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      const next = measureDialogs();
      setDialogs((previous) =>
        previous.open === next.open &&
        previous.wide === next.wide &&
        previous.height === next.height
          ? previous
          : next
      );
    };
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(update);
    };

    const observer = new MutationObserver(schedule);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-state", "class"],
    });
    window.addEventListener("resize", schedule);
    update();

    return () => {
      if (frame) cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", schedule);
    };
  }, []);

  // Fit the window to the panel, widening and growing while a dialog is open.
  useEffect(() => {
    if (contentHeight <= 0) return;
    const width = dialogs.wide ? BROWSER_CREDENTIALS_DIALOG_WIDTH : BROWSER_CREDENTIALS_WIDTH;
    const minimum = dialogs.open
      ? Math.max(
          dialogs.height + BROWSER_CREDENTIALS_DIALOG_MARGIN * 2,
          dialogs.wide ? WIDE_DIALOG_MIN_HEIGHT : SHORT_DIALOG_MIN_HEIGHT
        )
      : 0;
    const wanted = Math.max(contentHeight + CARD_BORDER, minimum, BROWSER_CREDENTIALS_MIN_HEIGHT);
    const height = Math.min(Math.ceil(wanted), BROWSER_CREDENTIALS_MAX_HEIGHT);

    const previous = appliedSize.current;
    if (previous && previous.width === width && previous.height === height) return;
    appliedSize.current = { width, height };
    void getCurrentWindow()
      .setSize(new LogicalSize(width, height))
      .catch((error: unknown) => {
        console.error("Failed to resize the browser credentials window:", error);
      });
  }, [contentHeight, dialogs]);

  // Close on losing focus (after the initial focus has arrived), except while
  // a dialog inside the window is open; Escape closes when no dialog is up.
  useEffect(() => {
    const appWindow = getCurrentWindow();
    let disposed = false;
    let everFocused = false;
    let unlisten: (() => void) | undefined;

    const hasOpenDialog = () => measureDialogs().open;

    void appWindow
      .isFocused()
      .then((focused) => {
        if (focused) everFocused = true;
      })
      .catch((error: unknown) => {
        console.error("Failed to read the credentials window focus:", error);
      });

    void appWindow
      .onFocusChanged(({ payload: focused }) => {
        if (disposed) return;
        if (focused) {
          everFocused = true;
          return;
        }
        if (!everFocused) return;
        if (hasOpenDialog()) return;
        void closeWindow();
      })
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch((error: unknown) => {
        console.error("Failed to watch the credentials window focus:", error);
      });

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.repeat) return;
      if (hasOpenDialog()) return;
      event.preventDefault();
      void closeWindow();
    };
    window.addEventListener("keydown", onKeyDown);

    return () => {
      disposed = true;
      unlisten?.();
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [closeWindow]);

  const openCreateCredential = () => {
    if (!origin) return;
    setCredentialError(null);
    setCredentialDialog({ mode: "create" });
  };

  const openEditCredential = (entry: BrowserCredentialView) => {
    setCredentialError(null);
    setCredentialDialog({ mode: "edit", entry });
  };

  const closeCredentialDialog = () => {
    setCredentialDialog(null);
    setCredentialError(null);
  };

  const handleCredentialSave = async (input: BrowserCredentialInput) => {
    try {
      await credentials.save(input);
      toast.success(t("browser.credentials.saved"));
      setCredentialError(null);
    } catch (failure) {
      console.error("Failed to save a website account:", failure);
      setCredentialError(t(browserErrorKeyOf(failure)));
      // The dialog keeps the typed values open on a rejection.
      throw failure;
    }
  };

  const handleFillCredential = async (entry: BrowserCredentialView) => {
    if (!tabId || !origin) return;
    try {
      await credentials.fill(tabId, entry.id);
      // The backend injected the values; the main window toasts the wording
      // once this popup has closed and the page is visible again.
      await closeWindow(true);
    } catch (failure) {
      console.error("Failed to fill a saved website account:", failure);
      toast.error(t(browserErrorKeyOf(failure)));
    }
  };

  const handleRemoveCredential = async (entry: BrowserCredentialView) => {
    try {
      await credentials.remove(entry.id);
    } catch (failure) {
      console.error("Failed to remove a saved website account:", failure);
      toast.error(t(browserErrorKeyOf(failure)));
    }
  };

  const handleUnlockVault = () => {
    void requestVaultUnlock().then((unlocked) => {
      if (unlocked) void credentials.refresh();
    });
  };

  const handleManageCredentials = () => {
    void openVaultWindow()
      .then(() => closeWindow())
      .catch((error: unknown) => {
        console.error("Failed to open the vault window:", error);
        toast.error(t("browser.error.internal"));
      });
  };

  return (
    <>
      <div className="bg-popover text-popover-foreground flex h-screen w-screen flex-col overflow-hidden rounded-lg border shadow-lg">
        <div ref={contentRef} className="flex w-full flex-col">
          <CredentialsPanelBody
            origin={origin ?? ""}
            insecure={insecure}
            entries={credentials.entries}
            loading={credentials.loading}
            error={credentials.error}
            onRetry={() => void credentials.refresh()}
            locked={credentials.locked}
            initialized={credentials.initialized}
            onUnlock={handleUnlockVault}
            onAdd={openCreateCredential}
            onEdit={openEditCredential}
            onRemove={handleRemoveCredential}
            onFill={handleFillCredential}
            onManage={handleManageCredentials}
          />
        </div>
      </div>

      <CredentialDialog
        open={credentialDialog !== null}
        origin={origin ?? ""}
        entry={credentialDialog?.mode === "edit" ? credentialDialog.entry : null}
        onOpenChange={(next) => {
          if (!next) closeCredentialDialog();
        }}
        onSave={handleCredentialSave}
        error={credentialError}
      />

      <VaultUnlockDialog />
    </>
  );
}
