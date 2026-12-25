import { useCallback, useRef, useState } from "react";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { toast } from "sonner";
import { browser as browserCommands, type Bounds } from "@/commands";
import i18n from "@/i18n";
import { findTabForUrl } from "@/lib/browser-open";
import { DOCUMENT_ID, newRunId } from "@/lib/document-id";

/** One browser tab: a blank one has no URL and, more importantly, no webview. */
export type BrowserTab = {
  /** Tab id, `[a-z0-9]{8}`; used for the webview label and every command. */
  id: string;
  /** The address it is on; `null` means a blank tab that was never navigated. */
  url: string | null;
};

export type BrowserTabs = {
  tabs: BrowserTab[];
  activeId: string;
  active: BrowserTab;
  /** Adds a blank tab and activates it. */
  addBlank: () => string;
  /** Opens a URL: reuse a tab already on it, otherwise open a new one. */
  openUrl: (url: string) => void;
  activate: (id: string) => void;
  /** Closes a tab; closing the last one leaves a fresh blank tab behind. */
  closeTab: (id: string) => void;
  /** Address bar submit: navigates the tab, creating its webview on the first try. */
  navigate: (id: string, url: string) => void;
  /** The address the backend reports, only for display — never navigates. */
  setUrl: (id: string, url: string) => void;
};

type TabsState = {
  tabs: BrowserTab[];
  activeId: string;
};

/** Length of a tab id; the backend's label parser requires `[a-z0-9]` only. */
const TAB_ID_LENGTH = 8;

/** A random id drawn from `[a-z0-9]`; a `.` would make the label unparsable. */
function randomTabId(): string {
  return Math.random()
    .toString(36)
    .slice(2, 2 + TAB_ID_LENGTH)
    .padEnd(TAB_ID_LENGTH, "0");
}

/** A fresh tab id, retried until it does not collide with `existing`. */
function newTabId(existing: readonly BrowserTab[]): string {
  let id = randomTabId();
  while (existing.some((tab) => tab.id === id)) id = randomTabId();
  return id;
}

/**
 * The tab to activate once `closedId` is gone, or `null` when none is left.
 *
 * Closing a tab that is not the active one leaves the selection alone. Closing
 * the active one prefers the tab to its left, falls back to the right, and
 * reports `null` when the list becomes empty (the caller adds a blank tab).
 */
export function nextActiveAfterClose(
  tabs: readonly BrowserTab[],
  activeId: string,
  closedId: string
): string | null {
  if (closedId !== activeId) return activeId;

  const index = tabs.findIndex((tab) => tab.id === closedId);
  if (index < 0) return activeId;
  if (tabs.length <= 1) return null;

  return index > 0 ? tabs[index - 1].id : tabs[index + 1].id;
}

/** Shows a failed command as the browser's own i18n copy, never the raw error. */
function reportCommandError(error: unknown): void {
  console.error("Browser command failed:", error);
  const code = browserCommands.isBrowserError(error) ? error.code : "internal";
  toast.error(i18n.t(browserCommands.browserErrorKey(code)));
}

/**
 * The browser's tab state machine.
 *
 * A blank tab deliberately has no webview: the native view is only created on
 * the tab's first navigation (`navigate` when `url` is still `null`), and it
 * stays alive when the tab is switched away from — visibility is the caller's
 * job, not this hook's. Closing is the only path that destroys one.
 */
export function useBrowserTabs(measure: () => Bounds): BrowserTabs {
  const [state, setState] = useState<TabsState>(() => {
    const first: BrowserTab = { id: randomTabId(), url: null };
    return { tabs: [first], activeId: first.id };
  });

  // Callbacks read the newest tabs without being rebuilt on every update: the
  // address poll changing one URL must not disturb a navigation in flight.
  const stateRef = useRef(state);
  stateRef.current = state;

  // Same idea for the measurement: only the open call needs it, and it needs
  // the rectangle as it is at that moment, not as it was when the hook ran.
  const measureRef = useRef(measure);
  measureRef.current = measure;

  /** Opens or navigates one tab, then records the address it was sent to. */
  const load = useCallback((tabId: string, current: string | null, url: string) => {
    const bounds = measureRef.current();
    const request =
      current === null
        ? browserCommands.open({
            window: getCurrentWebviewWindow().label,
            document: DOCUMENT_ID,
            run: newRunId(),
            tabId,
            url,
            bounds,
          })
        : browserCommands.navigate(tabId, url);

    void request
      .then(() => {
        setState((prev) => ({
          ...prev,
          tabs: prev.tabs.map((tab) => (tab.id === tabId ? { ...tab, url } : tab)),
        }));
      })
      .catch(reportCommandError);
  }, []);

  const navigate = useCallback(
    (id: string, raw: string) => {
      const url = raw.trim();
      if (!url) return;

      const tab = stateRef.current.tabs.find((candidate) => candidate.id === id);
      // A stale id is not worth an error: the caller passed what it had.
      if (!tab) return;

      load(id, tab.url, url);
    },
    [load]
  );

  const openUrl = useCallback(
    (raw: string) => {
      const url = raw.trim();
      if (!url) return;

      const { tabs } = stateRef.current;
      const reuse = findTabForUrl(
        tabs.map((tab) => tab.url),
        url
      );

      if (reuse !== null) {
        const tab = tabs[reuse];
        setState((prev) => ({ ...prev, activeId: tab.id }));
        load(tab.id, tab.url, url);
        return;
      }

      const tab: BrowserTab = { id: newTabId(tabs), url: null };
      setState((prev) => ({ tabs: [...prev.tabs, tab], activeId: tab.id }));
      load(tab.id, null, url);
    },
    [load]
  );

  const addBlank = useCallback(() => {
    const tab: BrowserTab = { id: newTabId(stateRef.current.tabs), url: null };
    setState((prev) => ({ tabs: [...prev.tabs, tab], activeId: tab.id }));
    return tab.id;
  }, []);

  const activate = useCallback((id: string) => {
    setState((prev) =>
      prev.activeId !== id && prev.tabs.some((tab) => tab.id === id)
        ? { ...prev, activeId: id }
        : prev
    );
  }, []);

  const closeTab = useCallback((id: string) => {
    if (!stateRef.current.tabs.some((tab) => tab.id === id)) return;

    // A blank tab has no webview, so the backend treats this as a no-op; a
    // failure still must not stop the tab from disappearing from the list.
    void browserCommands
      .close(id)
      .catch((error: unknown) => console.error("Failed to close a browser tab:", error));

    setState((prev) => {
      const remaining = prev.tabs.filter((tab) => tab.id !== id);
      if (remaining.length === 0) {
        const blank: BrowserTab = { id: newTabId([]), url: null };
        return { tabs: [blank], activeId: blank.id };
      }
      if (prev.activeId !== id) return { ...prev, tabs: remaining };

      const next = nextActiveAfterClose(prev.tabs, prev.activeId, id) ?? remaining[0].id;
      return { tabs: remaining, activeId: next };
    });
  }, []);

  const setUrl = useCallback((id: string, url: string) => {
    setState((prev) => {
      const tab = prev.tabs.find((candidate) => candidate.id === id);
      // The poll runs every 400ms; only a changed address needs a render.
      if (!tab || tab.url === url) return prev;
      return {
        ...prev,
        tabs: prev.tabs.map((candidate) =>
          candidate.id === id ? { ...candidate, url } : candidate
        ),
      };
    });
  }, []);

  const active = state.tabs.find((tab) => tab.id === state.activeId) ?? state.tabs[0];

  return {
    tabs: state.tabs,
    activeId: state.activeId,
    active,
    addBlank,
    openUrl,
    activate,
    closeTab,
    navigate,
    setUrl,
  };
}
