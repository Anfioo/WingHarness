import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { openUrl as openExternal } from "@tauri-apps/plugin-opener";
import { Plus, X } from "lucide-react";
import { Popover as PopoverPrimitive } from "radix-ui";
import { toast } from "sonner";
import {
  browser as browserCommands,
  type Bounds,
  type BrowserCredentialInput,
  type BrowserCredentialView,
  type Link,
} from "@/commands";
import { BlankPage } from "@/components/browser/blank-page";
import { BrowserToolbar } from "@/components/browser/browser-toolbar";
import { CredentialDialog } from "@/components/browser/credential-dialog";
import { CredentialsPanel } from "@/components/browser/credentials-panel";
import { Popover } from "@/components/ui/popover";
import { useAppTranslation } from "@/hooks/use-app-translation";
import {
  browserErrorKeyOf,
  isInsecureOrigin,
  originOf,
  useBrowserCredentials,
} from "@/hooks/use-browser-credentials";
import { useBrowserTabs } from "@/hooks/use-browser-tabs";
import { requestVaultUnlock } from "@/hooks/use-vault-unlock";
import { usePageActive } from "@/lib/page-active";
import { openVaultWindow } from "@/lib/vault-window";
import { cn } from "@/lib/utils";

/** How often the backend is asked where the active tab is. */
const URL_POLL_INTERVAL = 400;

/** How many bookmarks a blank tab shows. */
const BLANK_PAGE_LINK_LIMIT = 12;

/** Which form the account dialog is showing, or nothing. */
type CredentialDialogState = { mode: "create" } | { mode: "edit"; entry: BrowserCredentialView };

export type WebViewProps = {
  /** Whether this view is the one on screen (false while the Apps view shows). */
  pageVisible?: boolean;
  /** Whether a dialog owned by the page is covering the web view. */
  overlayOpen?: boolean;
  /** A URL handed over by a sidebar bookmark; consume it and call the callback. */
  openRequest: string | null;
  onOpenRequestHandled: () => void;
  /** Bookmark bodies, for the blank tab's grid. */
  links: Link[];
  linksLoading: boolean;
  linksError: string | null;
  onRetryLinks: () => void;
  onAddBookmark: () => void;
};

/** The host a tab is titled with, or `null` when the address has none. */
function tabHost(url: string | null): string | null {
  if (!url) return null;
  try {
    const absolute = /^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `https://${url}`;
    return new URL(absolute).host || null;
  } catch {
    return null;
  }
}

/**
 * The web view: tab strip, address toolbar and the native page container.
 *
 * A tab's page is an OS-level child webview, not an element inside this tree,
 * so this component does what an iframe would not need:
 *
 * 1. **Reserves the space.** The empty-looking box below is the rectangle the
 *    webview is moved onto; it is re-measured whenever the layout moves.
 * 2. **Says when it is hidden.** CSS cannot hide a native view, so switching
 *    tabs (or caching the page) explicitly hides the pages that are not on
 *    screen. Nothing but closing a tab destroys one.
 */
export default function WebView({
  pageVisible = true,
  overlayOpen = false,
  openRequest,
  onOpenRequestHandled,
  links,
  linksLoading,
  linksError,
  onRetryLinks,
  onAddBookmark,
}: WebViewProps) {
  const { t } = useAppTranslation();
  const pageActive = usePageActive();

  const slot = useRef<HTMLDivElement>(null);
  const addressRef = useRef<HTMLInputElement>(null);
  // Whether focus is inside the address edit region; the poll must not
  // overwrite a draft while the user is still editing or about to submit it.
  const editing = useRef(false);
  const [draft, setDraft] = useState("");
  const tabRefs = useRef(new Map<string, HTMLButtonElement>());
  const pendingFocusTab = useRef<string | null>(null);

  /** The rectangle the active tab's webview belongs on, in logical pixels. */
  const measure = useCallback((): Bounds => {
    const rect = slot.current?.getBoundingClientRect();
    return {
      x: rect?.left ?? 0,
      y: rect?.top ?? 0,
      width: Math.max(1, rect?.width ?? 1),
      height: Math.max(1, rect?.height ?? 1),
    };
  }, []);

  const { tabs, activeId, active, addBlank, openUrl, activate, closeTab, navigate, setUrl } =
    useBrowserTabs(measure);

  const activeUrl = active.url;
  const activeLoaded = activeUrl !== null;
  // Accounts are keyed by the exact origin, not the host: two ports or two
  // schemes are different sites and never share a password.
  const activeOrigin = useMemo(() => (activeUrl ? originOf(activeUrl) : null), [activeUrl]);
  const insecure = isInsecureOrigin(activeOrigin);
  const credentials = useBrowserCredentials(activeOrigin);

  const [credentialsOpen, setCredentialsOpen] = useState(false);
  const [credentialDialog, setCredentialDialog] = useState<CredentialDialogState | null>(null);
  const [credentialError, setCredentialError] = useState<string | null>(null);
  // A save closes the dialog; this asks for the panel to come back with the
  // refreshed list instead of leaving the user on a blank page.
  const reopenPanelAfterSave = useRef(false);

  const loadedKey = tabs
    .filter((tab) => tab.url !== null)
    .map((tab) => tab.id)
    .join(",");

  const untitledLabel = t("browser.tabs.untitled");
  const baseTitles = tabs.map((tab) => tabHost(tab.url) ?? untitledLabel);
  const titleCounts = new Map<string, number>();
  for (const base of baseTitles) titleCounts.set(base, (titleCounts.get(base) ?? 0) + 1);
  const seenTitles = new Map<string, number>();
  const tabLabels = baseTitles.map((base) => {
    const total = titleCounts.get(base) ?? 1;
    if (total <= 1) return base;
    const ordinal = (seenTitles.get(base) ?? 0) + 1;
    seenTitles.set(base, ordinal);
    return `${base} (${ordinal})`;
  });

  // Tabbing activates a tab only when it changes; keep the active one in view
  // without scrolling when it already is.
  useEffect(() => {
    tabRefs.current.get(activeId)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeId]);

  // Closing the focused tab hands focus to the adjacent tab (or the fresh
  // blank tab when the list became empty).
  useEffect(() => {
    const target = pendingFocusTab.current;
    if (!target) return;
    const nextId = target === "__active__" ? activeId : target;
    const button = tabRefs.current.get(nextId);
    if (!button) return;
    pendingFocusTab.current = null;
    button.focus();
  }, [tabs, activeId]);

  // A tab switch or a fresh address replaces the draft, unless the user is
  // typing into it right now.
  useEffect(() => {
    if (!editing.current) setDraft(activeUrl ?? "");
  }, [activeId, activeUrl]);

  // The panel belongs to the site it was opened on; a new tab or a new origin
  // must not leave another site's accounts on screen.
  useEffect(() => {
    setCredentialsOpen(false);
    setCredentialDialog(null);
    setCredentialError(null);
    reopenPanelAfterSave.current = false;
  }, [activeId, activeOrigin]);

  const syncBounds = useCallback(() => {
    // A blank tab has no webview to place; asking would only waste a round trip.
    // While the Apps view covers this one the slot has no rectangle to measure.
    if (!activeLoaded || !pageVisible) return;
    void browserCommands
      .setBounds(activeId, measure())
      .catch((error: unknown) => console.error("Failed to place a browser tab:", error));
  }, [pageVisible, activeId, activeLoaded, measure]);

  // Keep the active page where the container is. The observer catches layout
  // changes (window resize, sidebar collapse); the scroll listener catches an
  // ancestor scrolling, which resizes nothing. Both collapse into one frame.
  useEffect(() => {
    const element = slot.current;
    if (!element) return;

    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(syncBounds);
    };

    const observer = new ResizeObserver(schedule);
    observer.observe(element);
    window.addEventListener("resize", schedule);
    document.addEventListener("scroll", schedule, true);

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", schedule);
      document.removeEventListener("scroll", schedule, true);
    };
  }, [syncBounds]);

  // A popover or dialog drawn by the main webview cannot paint over a native
  // child page, so the page steps aside while any page-level overlay is up.
  const suspended = overlayOpen || credentialsOpen || credentialDialog !== null;

  // Show only the active page. A cached (off-screen) page hides all of them
  // rather than destroy them, so coming back does not reload anything.
  useEffect(() => {
    const ids = loadedKey === "" ? [] : loadedKey.split(",");
    for (const id of ids) {
      const visible = pageActive && pageVisible && id === activeId && !suspended;
      void browserCommands
        .setVisible(id, visible)
        .catch((error: unknown) => console.error("Failed to show or hide a browser tab:", error));
    }
    if (pageActive && pageVisible) syncBounds();
  }, [activeId, loadedKey, pageActive, pageVisible, suspended, syncBounds]);

  // Follow the active page's address. Client-side routing inside the page is
  // not reported to the host, so this is a poll, not an event.
  useEffect(() => {
    if (!pageActive || !pageVisible || !activeLoaded) return;

    let cancelled = false;
    const tick = async () => {
      try {
        const current = await browserCommands.currentUrl(activeId);
        if (cancelled) return;
        setUrl(activeId, current);
        if (!editing.current) setDraft(current);
      } catch (error) {
        // The page can be closed under us while a tab switches; not a finding.
        console.debug("Could not read a browser tab address:", error);
      }
    };

    void tick();
    const timer = setInterval(() => void tick(), URL_POLL_INTERVAL);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [activeId, activeLoaded, pageActive, pageVisible, setUrl]);

  // The sidebar bookmark channel's only entry point. The blank page's grid
  // calls `openUrl` directly, and both paths reuse `findTabForUrl` through it.
  // The ref guard keeps a development double-invoke from opening two tabs.
  const handledRequest = useRef<string | null>(null);
  useEffect(() => {
    if (openRequest === null) {
      handledRequest.current = null;
      return;
    }
    if (handledRequest.current === openRequest) return;

    handledRequest.current = openRequest;
    openUrl(openRequest);
    onOpenRequestHandled();
  }, [openRequest, onOpenRequestHandled, openUrl]);

  const recentLinks = useMemo(
    () => [...links].sort((a, b) => b.createdAt - a.createdAt).slice(0, BLANK_PAGE_LINK_LIMIT),
    [links]
  );

  const reportError = useCallback(
    (error: unknown) => {
      console.error("Browser command failed:", error);
      toast.error(t(browserErrorKeyOf(error)));
    },
    [t]
  );

  const run = useCallback(
    (command: () => Promise<void>) => {
      void command().catch(reportError);
    },
    [reportError]
  );

  const handleSubmit = () => {
    editing.current = false;
    const target = draft.trim();
    if (!target) return;
    if (target === activeUrl) {
      setDraft(activeUrl ?? "");
      return;
    }
    navigate(activeId, target);
  };

  const handleAddressEscape = () => {
    editing.current = false;
    setDraft(activeUrl ?? "");
    addressRef.current?.blur();
  };

  const openBlankTab = () => {
    editing.current = false;
    setDraft("");
    addBlank();
    addressRef.current?.focus();
    addressRef.current?.select();
  };

  const closeTabWithFocus = (id: string) => {
    const index = tabs.findIndex((tab) => tab.id === id);
    if (index < 0) return;
    const neighbor = index > 0 ? tabs[index - 1].id : (tabs[index + 1]?.id ?? null);
    pendingFocusTab.current = neighbor ?? "__active__";
    closeTab(id);
  };

  const handleOpenExternal = () => {
    const target = draft.trim() || activeUrl || "";
    if (!target) return;
    void openExternal(target).catch((error: unknown) => {
      console.error("Failed to open an address externally:", error);
      toast.error(t("browser.address.invalid"));
    });
  };

  const closeCredentialDialog = () => {
    setCredentialDialog(null);
    setCredentialError(null);

    if (reopenPanelAfterSave.current) {
      reopenPanelAfterSave.current = false;
      setCredentialsOpen(true);
    }
  };

  const openCreateCredential = () => {
    if (!activeOrigin) return;
    reopenPanelAfterSave.current = false;
    setCredentialsOpen(false);
    setCredentialError(null);
    setCredentialDialog({ mode: "create" });
  };

  const openEditCredential = (entry: BrowserCredentialView) => {
    reopenPanelAfterSave.current = false;
    setCredentialsOpen(false);
    setCredentialError(null);
    setCredentialDialog({ mode: "edit", entry });
  };

  const handleCredentialSave = async (input: BrowserCredentialInput) => {
    try {
      await credentials.save(input);
      toast.success(t("browser.credentials.saved"));
      setCredentialError(null);
      reopenPanelAfterSave.current = true;
    } catch (failure) {
      console.error("Failed to save a website account:", failure);
      setCredentialError(t(browserErrorKeyOf(failure)));
      // The dialog keeps the typed values open on a rejection.
      throw failure;
    }
  };

  const handleFillCredential = async (entry: BrowserCredentialView) => {
    if (!activeLoaded) return;
    try {
      await credentials.fill(activeId, entry.id);
      // The backend injected the values; whether the form took them is the
      // page's business, so the wording stays "requested".
      toast.success(t("browser.credentials.fillRequested"));
      setCredentialsOpen(false);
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
    setCredentialsOpen(false);
    void openVaultWindow().catch((error: unknown) => {
      console.error("Failed to open the vault window:", error);
      toast.error(t("browser.error.internal"));
    });
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;

    switch (event.key.toLowerCase()) {
      case "t":
        event.preventDefault();
        openBlankTab();
        break;
      case "w":
        event.preventDefault();
        editing.current = false;
        closeTabWithFocus(activeId);
        break;
      case "l":
        event.preventDefault();
        addressRef.current?.focus();
        addressRef.current?.select();
        break;
      default:
        break;
    }
  };

  return (
    // Shortcuts are scoped to this view rather than `window`, so they cannot
    // fight the app's global ones. Focusable only to receive a click's focus.
    <div
      tabIndex={-1}
      onKeyDown={handleKeyDown}
      className="flex h-full min-h-0 flex-col outline-none"
    >
      <div className="bg-muted/20 flex h-9 shrink-0 items-center gap-1 overflow-x-auto border-b px-2">
        {tabs.map((tab, index) => {
          const isActive = tab.id === activeId;
          const label = tabLabels[index];
          const closeLabel = t("browser.tabs.closeNamed", { title: label });
          return (
            <div
              key={tab.id}
              className={cn(
                "relative flex h-6 max-w-48 shrink-0 items-center rounded-md border text-xs",
                isActive
                  ? "bg-background shadow-sm"
                  : "text-muted-foreground hover:text-foreground border-transparent"
              )}
            >
              {isActive && (
                <span
                  aria-hidden
                  className="bg-foreground pointer-events-none absolute top-1 bottom-1 left-1 w-0.5 rounded-full"
                />
              )}
              <button
                type="button"
                ref={(node) => {
                  if (node) tabRefs.current.set(tab.id, node);
                  else tabRefs.current.delete(tab.id);
                }}
                className={cn(
                  "focus-visible:outline-foreground h-full min-w-0 flex-1 truncate rounded-md text-left focus-visible:outline-2 focus-visible:outline-offset-[-2px]",
                  isActive ? "pr-1 pl-2.5" : "px-2"
                )}
                aria-current={isActive ? "page" : undefined}
                title={label}
                onClick={() => activate(tab.id)}
              >
                {label}
              </button>
              <button
                type="button"
                className="focus-visible:outline-foreground hover:bg-muted flex size-6 shrink-0 items-center justify-center rounded-md focus-visible:outline-2 focus-visible:outline-offset-[-2px]"
                aria-label={closeLabel}
                title={closeLabel}
                onClick={(event) => {
                  // Without this the click would also select the tab it closes.
                  event.stopPropagation();
                  closeTabWithFocus(tab.id);
                }}
              >
                <X className="size-3" aria-hidden />
              </button>
            </div>
          );
        })}

        <button
          type="button"
          className="focus-visible:outline-foreground hover:bg-muted flex size-6 shrink-0 items-center justify-center rounded-md focus-visible:outline-2 focus-visible:outline-offset-[-2px]"
          aria-label={t("browser.tabs.new")}
          title={t("browser.tabs.new")}
          onClick={openBlankTab}
        >
          <Plus className="size-3.5" aria-hidden />
        </button>
      </div>

      <Popover open={credentialsOpen} onOpenChange={setCredentialsOpen}>
        <div className="relative">
          <BrowserToolbar
            address={draft}
            onAddressChange={setDraft}
            onSubmit={handleSubmit}
            onBack={() => run(() => browserCommands.back(activeId))}
            onForward={() => run(() => browserCommands.forward(activeId))}
            onReload={() => run(() => browserCommands.reload(activeId))}
            onDevtools={() => run(() => browserCommands.devtools(activeId))}
            onOpenExternal={handleOpenExternal}
            onEscape={handleAddressEscape}
            disabled={!activeLoaded}
            credentialsDisabled={!activeLoaded || !activeOrigin}
            credentialsActive={credentialsOpen}
            onCredentials={() => setCredentialsOpen((open) => !open)}
            addressRef={addressRef}
            onEditingChange={(next) => {
              editing.current = next;
              if (!next) setDraft(activeUrl ?? "");
            }}
          />
          {/* The toolbar's key button is the last item, so its rectangle is the
              toolbar's bottom-right corner; this invisible anchor sits on it. */}
          <PopoverPrimitive.Anchor asChild>
            <span aria-hidden className="pointer-events-none absolute top-1 right-2 size-6" />
          </PopoverPrimitive.Anchor>
        </div>

        <CredentialsPanel
          origin={activeOrigin ?? ""}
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
      </Popover>

      <CredentialDialog
        open={credentialDialog !== null}
        origin={activeOrigin ?? ""}
        entry={credentialDialog?.mode === "edit" ? credentialDialog.entry : null}
        onOpenChange={(next) => {
          if (!next) closeCredentialDialog();
        }}
        onSave={handleCredentialSave}
        error={credentialError}
      />

      {/* The space the active webview is moved onto. The app draws nothing here
          while a page is loaded — the native view covers it. */}
      <div ref={slot} tabIndex={-1} className="relative min-h-0 flex-1 outline-none">
        {!activeLoaded && (
          <BlankPage
            links={recentLinks}
            onOpen={openUrl}
            onAddBookmark={onAddBookmark}
            loading={linksLoading}
            error={linksError}
            onRetry={onRetryLinks}
          />
        )}
      </div>
    </div>
  );
}
