import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { openUrl as openExternal } from "@tauri-apps/plugin-opener";
import { Plus, X } from "lucide-react";
import { toast } from "sonner";
import { browser as browserCommands, type Bounds, type Link } from "@/commands";
import { BlankPage } from "@/components/browser/blank-page";
import { BrowserToolbar } from "@/components/browser/browser-toolbar";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useBrowserTabs } from "@/hooks/use-browser-tabs";
import { usePageActive } from "@/lib/page-active";
import { cn } from "@/lib/utils";

/** How often the backend is asked where the active tab is. */
const URL_POLL_INTERVAL = 400;

/** How many bookmarks a blank tab shows. */
const BLANK_PAGE_LINK_LIMIT = 12;

export type WebViewProps = {
  /** A URL handed over by a sidebar bookmark; consume it and call the callback. */
  openRequest: string | null;
  onOpenRequestHandled: () => void;
  /** Bookmark bodies, for the blank tab's grid. */
  links: Link[];
  linksLoading: boolean;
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
  openRequest,
  onOpenRequestHandled,
  links,
  linksLoading,
  onAddBookmark,
}: WebViewProps) {
  const { t } = useAppTranslation();
  const pageActive = usePageActive();

  const slot = useRef<HTMLDivElement>(null);
  const addressRef = useRef<HTMLInputElement>(null);
  // Whether the address input has focus; the poll must not overwrite a draft.
  const editing = useRef(false);
  const [draft, setDraft] = useState("");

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
  const loadedKey = tabs
    .filter((tab) => tab.url !== null)
    .map((tab) => tab.id)
    .join(",");

  // A tab switch or a fresh address replaces the draft, unless the user is
  // typing into it right now.
  useEffect(() => {
    if (!editing.current) setDraft(activeUrl ?? "");
  }, [activeId, activeUrl]);

  const syncBounds = useCallback(() => {
    // A blank tab has no webview to place; asking would only waste a round trip.
    if (!activeLoaded) return;
    void browserCommands
      .setBounds(activeId, measure())
      .catch((error: unknown) => console.error("Failed to place a browser tab:", error));
  }, [activeId, activeLoaded, measure]);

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

  // Show only the active page. A cached (off-screen) page hides all of them
  // rather than destroy them, so coming back does not reload anything.
  useEffect(() => {
    const ids = loadedKey === "" ? [] : loadedKey.split(",");
    for (const id of ids) {
      const visible = pageActive && id === activeId;
      void browserCommands
        .setVisible(id, visible)
        .catch((error: unknown) => console.error("Failed to show or hide a browser tab:", error));
    }
    if (pageActive) syncBounds();
  }, [activeId, loadedKey, pageActive, syncBounds]);

  // Follow the active page's address. Client-side routing inside the page is
  // not reported to the host, so this is a poll, not an event.
  useEffect(() => {
    if (!pageActive || !activeLoaded) return;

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
  }, [activeId, activeLoaded, pageActive, setUrl]);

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
      const code = browserCommands.isBrowserError(error) ? error.code : "internal";
      toast.error(t(browserCommands.browserErrorKey(code)));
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

  const handleOpenExternal = () => {
    const target = draft.trim() || activeUrl || "";
    if (!target) return;
    void openExternal(target).catch((error: unknown) => {
      console.error("Failed to open an address externally:", error);
      toast.error(t("browser.address.invalid"));
    });
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;

    switch (event.key.toLowerCase()) {
      case "t":
        event.preventDefault();
        addBlank();
        addressRef.current?.focus();
        addressRef.current?.select();
        break;
      case "w":
        event.preventDefault();
        closeTab(activeId);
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
        {tabs.map((tab) => {
          const isActive = tab.id === activeId;
          return (
            <div
              key={tab.id}
              className={cn(
                "flex h-6 max-w-48 shrink-0 items-center rounded-md border text-xs",
                isActive
                  ? "bg-background shadow-sm"
                  : "text-muted-foreground hover:text-foreground border-transparent"
              )}
            >
              <button
                type="button"
                className="min-w-0 flex-1 truncate px-2 text-left"
                onClick={() => activate(tab.id)}
              >
                {tabHost(tab.url) ?? t("browser.tabs.untitled")}
              </button>
              <button
                type="button"
                className="hover:bg-muted mr-0.5 rounded p-1"
                title={t("browser.tabs.close")}
                onClick={(event) => {
                  // Without this the click would also select the tab it closes.
                  event.stopPropagation();
                  closeTab(tab.id);
                }}
              >
                <X className="size-3" />
              </button>
            </div>
          );
        })}

        <button
          type="button"
          className="hover:bg-muted flex size-6 shrink-0 items-center justify-center rounded-md"
          title={t("browser.tabs.new")}
          onClick={() => {
            addBlank();
            addressRef.current?.focus();
          }}
        >
          <Plus className="size-3.5" />
        </button>
      </div>

      <BrowserToolbar
        address={draft}
        onAddressChange={setDraft}
        onSubmit={handleSubmit}
        onBack={() => run(() => browserCommands.back(activeId))}
        onForward={() => run(() => browserCommands.forward(activeId))}
        onReload={() => run(() => browserCommands.reload(activeId))}
        onDevtools={() => run(() => browserCommands.devtools(activeId))}
        onOpenExternal={handleOpenExternal}
        disabled={!activeLoaded}
        addressRef={addressRef}
        onEditingChange={(next) => {
          editing.current = next;
          if (!next) setDraft(activeUrl ?? "");
        }}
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
          />
        )}
      </div>
    </div>
  );
}
