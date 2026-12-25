import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { openUrl as openExternal } from "@tauri-apps/plugin-opener";
import { AlertTriangle, Globe, Plus, X } from "lucide-react";
import { toast } from "sonner";
import { browser as browserCommands, type Bounds } from "@/commands";
import { serverForwardEnsureAuto, serverForwardReleaseAuto } from "@/commands/services/servers";
import { BrowserToolbar } from "@/components/browser/browser-toolbar";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { browserErrorKeyOf } from "@/hooks/use-browser-credentials";
import { DOCUMENT_ID, newRunId } from "@/lib/document-id";
import { errorText, serverErrorCodeKey } from "@/lib/servers/format";
import { cn } from "@/lib/utils";

/** How often the active page's current address is polled. */
const URL_POLL_INTERVAL = 400;
const TAB_ID_LENGTH = 8;

/** Where one tab's traffic goes: the address the user asked for. */
type TunnelTarget = {
  host: string;
  port: number;
  scheme: "http" | "https";
  ruleId: string;
  /** This navigation's hold on the auto rule; releases when it is replaced. */
  owner: string;
};

/** One server-scoped browser tab. */
type TunnelTab = {
  /** Tab id, `[a-z0-9]{8}`, shared with the backend webview label. */
  id: string;
  /** The local forwarded URL the webview was last sent to; `null` = blank. */
  localUrl: string | null;
  /** The address the webview reports right now (page-controlled routing). */
  currentUrl: string | null;
  target: TunnelTarget | null;
};

export type BrowserTabProps = {
  profileId: string;
  connected: boolean;
  /** Server tab and browser view are both on screen. */
  visible: boolean;
  /** A URL asked for by the port forwarding view, opened in a new tab. */
  request: { id: number; url: string } | null;
  onRequestHandled: () => void;
};

function randomTabId(): string {
  return Math.random()
    .toString(36)
    .slice(2, 2 + TAB_ID_LENGTH)
    .padEnd(TAB_ID_LENGTH, "0");
}

function newTabId(existing: readonly TunnelTab[]): string {
  let id = randomTabId();
  while (existing.some((tab) => tab.id === id)) id = randomTabId();
  return id;
}

/**
 * Adds a scheme when the user typed a bare host. Loopback, IP literals and
 * explicit ports are plain HTTP (where internal services live); other bare
 * hosts stay HTTPS.
 */
export function normalizeTunnelInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return trimmed;
  const authority = trimmed.split(/[/?#]/, 1)[0];
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !/^[^/:]+:\d+$/.test(authority)) return trimmed;
  const hostOnly = authority.replace(/:\d+$/, "");
  const isIp = /^\[[0-9a-f:]+\]$/i.test(hostOnly) || /^\d{1,3}(\.\d{1,3}){3}$/.test(hostOnly);
  const isLocal = /^(localhost|.*\.localhost)$/i.test(hostOnly);
  const hasPort = /:\d+$/.test(authority);
  return `${isIp || isLocal || hasPort ? "http" : "https"}://${trimmed}`;
}

function stripBrackets(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

function formatAuthority(host: string, port: number): string {
  const name = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  return `${name}:${port}`;
}

/** The address a user typed, as the remote target. */
function toRemoteUrl(localUrl: string, target: TunnelTarget): string {
  try {
    const parsed = new URL(localUrl);
    parsed.hostname = target.host.includes(":") ? `[${target.host}]` : target.host;
    const defaultPort = target.scheme === "https" ? 443 : 80;
    parsed.port = target.port === defaultPort ? "" : String(target.port);
    return parsed.toString();
  } catch {
    return `${target.scheme}://${formatAuthority(target.host, target.port)}`;
  }
}

/** Parses an "open in browser" address into the target it names. */
function parseRequestTarget(
  raw: string
): { host: string; port: number; scheme: "http" | "https" } | null {
  try {
    const parsed = new URL(normalizeTunnelInput(raw));
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    const scheme = parsed.protocol === "https:" ? "https" : "http";
    const host = stripBrackets(parsed.hostname);
    if (!host) return null;
    return {
      host,
      port: parsed.port ? Number(parsed.port) : scheme === "https" ? 443 : 80,
      scheme,
    };
  } catch {
    return null;
  }
}

/** Looks a tab's target host for its title. */
function tabTitle(tab: TunnelTab, untitled: string): string {
  if (!tab.target) return untitled;
  return formatAuthority(tab.target.host, tab.target.port);
}

type ResolvedTarget = {
  localUrl: string;
  remoteUrl: string;
  target: TunnelTarget;
};

/**
 * The server-scoped browser: every address is opened through an automatic
 * local port forward on the profile's SSH connection.
 *
 * Entering a URL creates (or reuses) an automatic local-forward rule for the
 * address's host and port, prefers the same local port, and loads the rewritten
 * loopback URL. The status strip shows both the remote and local address.
 */
export default function BrowserTab({
  profileId,
  connected,
  visible,
  request,
  onRequestHandled,
}: BrowserTabProps) {
  const { t } = useAppTranslation();
  const windowLabel = useMemo(() => getCurrentWebviewWindow().label, []);
  const slot = useRef<HTMLDivElement>(null);
  const addressRef = useRef<HTMLInputElement>(null);
  const editing = useRef(false);
  const [draft, setDraft] = useState("");
  const [tabs, setTabs] = useState<TunnelTab[]>(() => {
    const first: TunnelTab = { id: randomTabId(), localUrl: null, currentUrl: null, target: null };
    return [first];
  });
  const [activeId, setActiveId] = useState(() => tabs[0].id);
  const tabsRef = useRef(tabs);
  const activeIdRef = useRef(activeId);
  const tabRefs = useRef(new Map<string, HTMLButtonElement>());
  const pendingFocusTab = useRef<string | null>(null);
  const sequences = useRef(new Map<string, number>());
  const handledRequest = useRef<number | null>(null);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;

  const applyTabs = useCallback((update: (prev: TunnelTab[]) => TunnelTab[]) => {
    const next = update(tabsRef.current);
    tabsRef.current = next;
    setTabs(next);
  }, []);

  const applyActive = useCallback((id: string) => {
    activeIdRef.current = id;
    setActiveId(id);
  }, []);

  const measure = useCallback((): Bounds => {
    const rect = slot.current?.getBoundingClientRect();
    return {
      x: rect?.left ?? 0,
      y: rect?.top ?? 0,
      width: Math.max(1, rect?.width ?? 1),
      height: Math.max(1, rect?.height ?? 1),
    };
  }, []);

  const active = tabs.find((tab) => tab.id === activeId) ?? tabs[0];
  const activeLoaded = active.localUrl !== null;
  const activeCurrent = active.currentUrl ?? active.localUrl;
  const remoteDisplay =
    active.target && activeCurrent ? toRemoteUrl(activeCurrent, active.target) : "";
  const localDisplay = activeCurrent ?? "";

  // Keep the draft in step with the active tab's remote address unless the
  // user is editing it.
  useEffect(() => {
    if (!editing.current) setDraft(remoteDisplay);
  }, [activeId, remoteDisplay]);

  const describeFailure = useCallback(
    (failure: unknown): string => {
      const key = serverErrorCodeKey(failure);
      if (key) return t(key, { defaultValue: errorText(failure) });
      return t(browserErrorKeyOf(failure));
    },
    [t]
  );

  const resolveTarget = useCallback(
    async (raw: string, owner: string): Promise<ResolvedTarget> => {
      const address = normalizeTunnelInput(raw);
      let parsed: URL;
      try {
        parsed = new URL(address);
      } catch {
        throw new Error(t("browser.address.invalid"));
      }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new Error(t("browser.error.blockedNavigation"));
      }
      const scheme = parsed.protocol === "https:" ? "https" : "http";
      const host = stripBrackets(parsed.hostname);
      if (!host) throw new Error(t("browser.address.invalid"));
      const port = parsed.port ? Number(parsed.port) : scheme === "https" ? 443 : 80;

      const rule = await serverForwardEnsureAuto(profileId, host, port, owner);
      if (rule.status !== "running" || rule.actualBindPort === null) {
        throw new Error(rule.error ?? t("servers.browser.forwardFailed"));
      }
      const local = new URL(parsed.toString());
      local.hostname = "127.0.0.1";
      local.port = String(rule.actualBindPort);
      return {
        localUrl: local.toString(),
        remoteUrl: parsed.toString(),
        target: { host, port, scheme, ruleId: rule.id, owner },
      };
    },
    [profileId, t]
  );

  /** Connects one tab to a raw address through an automatic local forward. */
  const navigate = useCallback(
    async (tabId: string, raw: string) => {
      const trimmed = raw.trim();
      if (!trimmed) return;
      const tab = tabsRef.current.find((candidate) => candidate.id === tabId);
      if (!tab) return;
      if (!connected) {
        toast.error(t("servers.browser.notConnected"));
        return;
      }

      const sequence = (sequences.current.get(tabId) ?? 0) + 1;
      sequences.current.set(tabId, sequence);
      const owner = `${tabId}-${sequence}`;

      let resolved: ResolvedTarget;
      try {
        resolved = await resolveTarget(trimmed, owner);
      } catch (failure) {
        if (sequences.current.get(tabId) !== sequence) return;
        const message = failure instanceof Error ? failure.message : describeFailure(failure);
        toast.error(message);
        return;
      }
      if (sequences.current.get(tabId) !== sequence) {
        void serverForwardReleaseAuto(resolved.target.ruleId, owner).catch(() => {});
        return;
      }

      const previous = tab.target;
      const nextTab: TunnelTab = {
        ...tab,
        localUrl: resolved.localUrl,
        currentUrl: resolved.localUrl,
        target: resolved.target,
      };
      applyTabs((prev) => prev.map((item) => (item.id === tabId ? nextTab : item)));
      if (tabId === activeIdRef.current && !editing.current) setDraft(resolved.remoteUrl);

      try {
        if (tab.localUrl === null) {
          await browserCommands.open({
            window: windowLabel,
            document: DOCUMENT_ID,
            run: newRunId(),
            tabId,
            url: resolved.localUrl,
            bounds: measure(),
          });
        } else {
          await browserCommands.navigate(tabId, resolved.localUrl);
        }
      } catch (failure) {
        toast.error(t(browserErrorKeyOf(failure)));
        applyTabs((prev) => prev.map((item) => (item.id === tabId ? tab : item)));
        if (tabId === activeIdRef.current && !editing.current && tab.target && tab.localUrl) {
          setDraft(toRemoteUrl(tab.localUrl, tab.target));
        }
        void serverForwardReleaseAuto(resolved.target.ruleId, owner).catch(() => {});
        return;
      }

      if (
        previous &&
        (previous.ruleId !== resolved.target.ruleId || previous.owner !== resolved.target.owner)
      ) {
        void serverForwardReleaseAuto(previous.ruleId, previous.owner).catch((error: unknown) =>
          console.error("Failed to release an automatic forward:", error)
        );
      }
    },
    [applyTabs, connected, describeFailure, measure, resolveTarget, t, windowLabel]
  );

  const openBlankTab = useCallback(() => {
    const tab: TunnelTab = {
      id: newTabId(tabsRef.current),
      localUrl: null,
      currentUrl: null,
      target: null,
    };
    applyTabs((prev) => [...prev, tab]);
    applyActive(tab.id);
    editing.current = false;
    setDraft("");
    requestAnimationFrame(() => {
      addressRef.current?.focus();
      addressRef.current?.select();
    });
  }, [applyActive, applyTabs]);

  const closeTab = useCallback(
    (tabId: string) => {
      const original = tabsRef.current;
      const index = original.findIndex((candidate) => candidate.id === tabId);
      if (index < 0) return;
      const tab = original[index];
      void browserCommands
        .close(tabId)
        .catch((error: unknown) => console.error("Failed to close a tunnel tab:", error));
      if (tab.target) {
        void serverForwardReleaseAuto(tab.target.ruleId, tab.target.owner).catch(() => {});
      }
      let remaining = original.filter((candidate) => candidate.id !== tabId);
      if (remaining.length === 0) {
        remaining = [
          {
            id: newTabId([]),
            localUrl: null,
            currentUrl: null,
            target: null,
          },
        ];
      }
      const neighbor =
        original.length > 1 ? original[index > 0 ? index - 1 : index + 1].id : remaining[0].id;
      applyTabs(() => remaining);
      if (activeIdRef.current === tabId) {
        applyActive(remaining.some((item) => item.id === neighbor) ? neighbor : remaining[0].id);
      }
    },
    [applyActive, applyTabs]
  );

  // Close every owned webview and release every auto rule when this view goes
  // away (the server tab closed, the window closed or the page unloaded).
  useEffect(() => {
    const cleanup = () => {
      for (const tab of tabsRef.current) {
        if (tab.localUrl !== null) {
          void browserCommands.close(tab.id).catch(() => {});
        }
        if (tab.target) {
          void serverForwardReleaseAuto(tab.target.ruleId, tab.target.owner).catch(() => {});
        }
      }
    };
    window.addEventListener("pagehide", cleanup);
    return () => {
      window.removeEventListener("pagehide", cleanup);
      cleanup();
    };
  }, []);

  const syncBounds = useCallback(() => {
    if (!visibleRef.current) return;
    const tab = tabsRef.current.find((candidate) => candidate.id === activeIdRef.current);
    if (!tab || tab.localUrl === null) return;
    void browserCommands
      .setBounds(tab.id, measure())
      .catch((error: unknown) => console.error("Failed to place a tunnel tab:", error));
  }, [measure]);

  // Show the active tab's webview and hide the others; a hidden server tab or
  // another server view must hide them too because they paint above the DOM.
  useEffect(() => {
    for (const tab of tabs) {
      if (tab.localUrl === null) continue;
      const show = visible && tab.id === activeId;
      void browserCommands
        .setVisible(tab.id, show)
        .catch((error: unknown) => console.error("Failed to show or hide a tunnel tab:", error));
    }
    if (visible && activeLoaded) {
      const frame = requestAnimationFrame(syncBounds);
      return () => cancelAnimationFrame(frame);
    }
  }, [tabs, activeId, visible, activeLoaded, syncBounds]);

  // Follow layout changes while on screen.
  useEffect(() => {
    const element = slot.current;
    if (!element || !visible) return;
    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(syncBounds);
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(element);
    window.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", schedule);
    };
  }, [visible, syncBounds]);

  // Poll the active page's address so client-side routing updates the strip.
  useEffect(() => {
    if (!visible || !activeLoaded || !active.target) return;
    let cancelled = false;
    const tick = async () => {
      try {
        const current = await browserCommands.currentUrl(activeId);
        if (cancelled) return;
        applyTabs((prev) =>
          prev.map((tab) => (tab.id === activeId ? { ...tab, currentUrl: current } : tab))
        );
      } catch (error) {
        console.debug("Could not read a tunnel tab address:", error);
      }
    };
    void tick();
    const timer = setInterval(() => void tick(), URL_POLL_INTERVAL);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [activeId, activeLoaded, visible, active.target, applyTabs]);

  // Focus the tab that follows a closed one.
  useEffect(() => {
    const target = pendingFocusTab.current;
    if (!target) return;
    const nextId = target === "__active__" ? activeId : target;
    const button = tabRefs.current.get(nextId);
    if (!button) return;
    pendingFocusTab.current = null;
    button.focus();
  }, [tabs, activeId]);

  // The port forwarding view's "Open in browser" request.
  useEffect(() => {
    if (!request) {
      handledRequest.current = null;
      return;
    }
    if (handledRequest.current === request.id) return;
    handledRequest.current = request.id;

    // A tab already on the same target is brought forward instead of opening
    // a duplicate; otherwise a blank tab is filled, else a new tab is added.
    const requested = parseRequestTarget(request.url);
    const sameTab =
      requested &&
      tabsRef.current.find(
        (tab) =>
          tab.target !== null &&
          tab.localUrl !== null &&
          tab.target.host.toLowerCase() === requested.host.toLowerCase() &&
          tab.target.port === requested.port &&
          tab.target.scheme === requested.scheme
      );
    if (sameTab) {
      applyActive(sameTab.id);
      onRequestHandled();
      return;
    }

    const blank = tabsRef.current.find((tab) => tab.localUrl === null);
    let tabId: string;
    if (blank) {
      tabId = blank.id;
      applyActive(tabId);
    } else {
      const tab: TunnelTab = {
        id: newTabId(tabsRef.current),
        localUrl: null,
        currentUrl: null,
        target: null,
      };
      applyTabs((prev) => [...prev, tab]);
      applyActive(tab.id);
      tabId = tab.id;
    }
    void navigate(tabId, request.url);
    onRequestHandled();
  }, [applyActive, applyTabs, navigate, onRequestHandled, request]);

  const reportError = useCallback(
    (error: unknown) => {
      console.error("Browser command failed:", error);
      toast.error(t(browserErrorKeyOf(error)));
    },
    [t]
  );

  const handleSubmit = () => {
    editing.current = false;
    const target = draft.trim();
    if (!target) return;
    void navigate(activeId, target);
  };

  const handleEscape = () => {
    editing.current = false;
    setDraft(remoteDisplay);
    addressRef.current?.blur();
  };

  const openExternalAddress = () => {
    const target = draft.trim() || remoteDisplay;
    if (!target) return;
    void openExternal(target).catch((error: unknown) => {
      console.error("Failed to open an address externally:", error);
      toast.error(t("browser.address.invalid"));
    });
  };

  const closeTabWithFocus = (id: string) => {
    const index = tabs.findIndex((tab) => tab.id === id);
    if (index < 0) return;
    const neighbor = index > 0 ? tabs[index - 1].id : (tabs[index + 1]?.id ?? null);
    pendingFocusTab.current = neighbor ?? "__active__";
    closeTab(id);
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

  const untitled = t("browser.tabs.untitled");
  const baseTitles = tabs.map((tab) => tabTitle(tab, untitled));
  const titleCounts = new Map<string, number>();
  for (const title of baseTitles) titleCounts.set(title, (titleCounts.get(title) ?? 0) + 1);
  const seen = new Map<string, number>();
  const tabLabels = baseTitles.map((title) => {
    const total = titleCounts.get(title) ?? 1;
    if (total <= 1) return title;
    const ordinal = (seen.get(title) ?? 0) + 1;
    seen.set(title, ordinal);
    return `${title} (${ordinal})`;
  });

  return (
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
                onClick={() => {
                  editing.current = false;
                  applyActive(tab.id);
                }}
              >
                {label}
              </button>
              <button
                type="button"
                className="focus-visible:outline-foreground hover:bg-muted flex size-6 shrink-0 items-center justify-center rounded-md focus-visible:outline-2 focus-visible:outline-offset-[-2px]"
                aria-label={closeLabel}
                title={closeLabel}
                onClick={(event) => {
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

      <BrowserToolbar
        address={draft}
        onAddressChange={setDraft}
        onSubmit={handleSubmit}
        onBack={() => {
          if (activeLoaded) {
            void browserCommands.back(activeId).catch(reportError);
          }
        }}
        onForward={() => {
          if (activeLoaded) {
            void browserCommands.forward(activeId).catch(reportError);
          }
        }}
        onReload={() => {
          if (!active.target || !activeCurrent) return;
          void navigate(activeId, toRemoteUrl(activeCurrent, active.target));
        }}
        onDevtools={() => {
          if (activeLoaded) {
            void browserCommands.devtools(activeId).catch(reportError);
          }
        }}
        onOpenExternal={openExternalAddress}
        onEscape={handleEscape}
        disabled={!activeLoaded}
        credentialsDisabled
        credentialsActive={false}
        onCredentials={() => {}}
        addressRef={addressRef}
        onEditingChange={(next) => {
          editing.current = next;
          if (!next) setDraft(remoteDisplay);
        }}
      />

      {active.target && (
        <div className="bg-muted/30 text-muted-foreground flex shrink-0 flex-wrap items-center gap-x-2 gap-y-0.5 border-b px-2 py-1 text-[11px]">
          <span className="shrink-0">{t("servers.browser.remoteLabel")}</span>
          <code className="text-foreground min-w-0 truncate font-mono">{remoteDisplay}</code>
          <span aria-hidden>→</span>
          <span className="shrink-0">{t("servers.browser.localLabel")}</span>
          <code className="text-foreground min-w-0 truncate font-mono">{localDisplay}</code>
        </div>
      )}

      {!connected && (
        <div className="border-border bg-muted/30 text-muted-foreground flex shrink-0 items-center gap-2 border-b px-3 py-1.5 text-xs">
          <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
          {t("servers.browser.notConnected")}
        </div>
      )}

      <div ref={slot} tabIndex={-1} className="relative min-h-0 flex-1 outline-none">
        {!activeLoaded && (
          <div className="text-muted-foreground flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-xs">
            <Globe className="size-8 opacity-60" aria-hidden />
            <p className="text-foreground text-sm font-medium">{t("servers.browser.blankTitle")}</p>
            <p className="max-w-md">{t("servers.browser.blank")}</p>
          </div>
        )}
      </div>
    </div>
  );
}
