import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AgentOverlay } from "@/components/servers/agent-terminal/agent-overlay";
import { TerminalFocus } from "@/components/servers/agent-terminal/terminal-focus";
import { confirmTerminalDisplay } from "@/lib/servers/terminal-display";
import { useServerAgentShells } from "@/hooks/use-server-agent-shells";
import { AlertTriangle, Loader2, Plus, RefreshCw } from "lucide-react";
import {
  base64ToBytes,
  serverAgentShellClose,
  serverAgentShellPresented,
  serverConnect,
  serverConnectionClose,
  serverDisconnect,
  serverResize,
  serverWrite,
} from "@/commands/services/servers";
import {
  isServerError,
  serverErrorCode,
  type ConnectOutcome,
  type ConnectionState,
  type AgentShellSession,
  type AgentTarget,
} from "@/commands/services/servers/types";
import type { HostKeyRequest } from "@/components/servers/host-key-dialog";
import {
  useTerminalTheme,
  XtermHost,
  type TerminalSize,
  type XtermHostHandle,
} from "@/components/terminal/xterm-host";
import { SessionTabStrip } from "@/components/terminal/session-tab-strip";
import { Button } from "@/components/ui/button";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { withVaultUnlock } from "@/hooks/use-vault-unlock";
import { errorText, serverErrorCodeKey } from "@/lib/servers/format";
import { cn } from "@/lib/utils";
import type { TerminalAppearancePrefs } from "@/commands";

const ENCODER = new TextEncoder();
/**
 * DECAWM, the terminal's own wrap mode. It belongs to the local xterm: writing
 * it to the remote pty makes the shell echo the bytes back as literal text
 * (`^[[?7h`) before it switches to raw mode.
 */
const AUTO_WRAP_ON = "\x1b[?7h";
const AUTO_WRAP_OFF = "\x1b[?7l";

type ShellStatus = "idle" | "connecting" | "ready" | "exited" | "failed";

function closeSession(tabId: string, sessionId: string) {
  return tabId === `agent-${sessionId}`
    ? serverAgentShellClose(sessionId)
    : serverDisconnect(sessionId);
}

type ShellState = {
  id: string;
  sessionId: string | null;
  status: ShellStatus;
  /** Reason the remote side gave when the shell ended, if any. */
  reason: string | null;
  error: unknown;
};

type ShellTab = ShellState &
  ({ kind: "user"; seq: number } | { kind: "agent"; agent: AgentShellSession });

function makeShellTab(seq: number): ShellTab {
  return {
    kind: "user",
    id: `shell-${Date.now()}-${seq}`,
    seq,
    sessionId: null,
    status: "idle",
    reason: null,
    error: null,
  };
}

function hostKeyRequest(
  failure: unknown,
  profileId: string,
  cols: number,
  rows: number
): HostKeyRequest {
  const detail = isServerError(failure) ? failure.detail : null;
  const read = (key: string): string => {
    const value = detail?.[key];
    return typeof value === "string" ? value : "";
  };
  const mode = serverErrorCode(failure) === "host-key-mismatch" ? "mismatch" : "unknown";
  return {
    profileId,
    // A mismatch reports the presented key as `presented`; first contact
    // reports it as `fingerprint`.
    fingerprint: mode === "mismatch" ? read("presented") : read("fingerprint"),
    algorithm: read("algorithm") || "unknown",
    cols,
    rows,
    mode,
    trusted: mode === "mismatch" ? read("trusted") : undefined,
  };
}

/** What the server tab drives from its own header. */
export type SshTabHandle = {
  /** Close every shell channel, then the profile's connection. */
  disconnectAll: () => Promise<void>;
  /** Re-open a shell in every tab that has no live session. */
  reconnectAll: () => void;
  /** Bind the connection a host-key retry produced to the tab that asked. */
  adoptConnection: (outcome: ConnectOutcome) => void;
};

export type SshTabProps = {
  profileId: string;
  /** Visible on screen: the terminal can only be measured and focused then. */
  active: boolean;
  prefs: TerminalAppearancePrefs;
  /** A fresh object for each request, even when refocusing the same session. */
  agentTarget?: AgentTarget;
  onAgentFocus?: () => void;
  onStateChange?: (state: ConnectionState) => void;
  onError?: (error: unknown) => void;
  onHostKeyRequired?: (request: HostKeyRequest) => void;
  expose?: (handle: SshTabHandle | null) => void;
};

/**
 * The shell tabs of one server. Every tab is an independent shell channel on
 * the profile's single SSH connection; the terminal panes stay mounted (hidden)
 * so switching tabs keeps the scrollback.
 *
 * Output and exit events are listened for once here and routed by session id,
 * so opening another shell does not add another pair of window listeners.
 */
export function SshTab({
  profileId,
  active,
  prefs,
  agentTarget,
  onAgentFocus,
  onStateChange,
  onError,
  onHostKeyRequired,
  expose,
}: SshTabProps) {
  const { t } = useAppTranslation();
  const theme = useTerminalTheme();

  const seqRef = useRef(0);
  const [tabs, setTabs] = useState<ShellTab[]>([]);
  const [initialized, setInitialized] = useState(false);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const earlyOutput = useRef(new Map<string, Uint8Array[]>());
  const [focus] = useState(() => new TerminalFocus());
  const wasActive = useRef(active);

  const tabsRef = useRef(tabs);
  useEffect(() => {
    tabsRef.current = tabs;
  }, [tabs]);

  const panesRef = useRef(new Map<string, XtermHostHandle>());
  /** Live channels only: an exited session stays in the tab state for display. */
  const sessionByTabRef = useRef(new Map<string, string>());
  /**
   * The reverse index, filled synchronously when a session is assigned. Output
   * events are routed through it rather than through React state, which only
   * commits after the first prompt may already have arrived.
   */
  const tabBySessionRef = useRef(new Map<string, string>());
  const inFlightRef = useRef(new Set<string>());
  /** Bumped by `disconnectAll` so connects that were already in flight give up. */
  const epochRef = useRef(0);
  const awaitingTabRef = useRef<string | null>(null);
  const disposedRef = useRef(false);

  const onStateChangeRef = useRef(onStateChange);
  const onErrorRef = useRef(onError);
  const onHostKeyRef = useRef(onHostKeyRequired);
  const exposeRef = useRef(expose);
  const autoWrapRef = useRef(prefs.autoWrap);
  useEffect(() => {
    onStateChangeRef.current = onStateChange;
  }, [onStateChange]);
  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);
  useEffect(() => {
    onHostKeyRef.current = onHostKeyRequired;
  }, [onHostKeyRequired]);
  useEffect(() => {
    exposeRef.current = expose;
  }, [expose]);
  useEffect(() => {
    autoWrapRef.current = prefs.autoWrap;
  }, [prefs.autoWrap]);

  /** Set the local terminal's wrap mode; never write this to the remote pty. */
  const applyAutoWrap = useCallback((tabId: string) => {
    panesRef.current.get(tabId)?.write(autoWrapRef.current ? AUTO_WRAP_ON : AUTO_WRAP_OFF);
  }, []);

  useEffect(() => {
    disposedRef.current = false;
    const channels = sessionByTabRef.current;
    const routes = tabBySessionRef.current;
    return () => {
      disposedRef.current = true;
      channels.forEach((sessionId, tabId) => {
        void closeSession(tabId, sessionId).catch(() => {});
      });
      channels.clear();
      routes.clear();
    };
  }, []);

  const patchTab = useCallback((tabId: string, patch: Partial<ShellState>) => {
    setTabs((prev) => prev.map((tab) => (tab.id === tabId ? { ...tab, ...patch } : tab)));
  }, []);

  const connectTab = useCallback(
    async (tabId: string) => {
      const handle = panesRef.current.get(tabId);
      if (
        !tabId.startsWith("shell-") ||
        !handle ||
        inFlightRef.current.has(tabId) ||
        sessionByTabRef.current.has(tabId)
      ) {
        return;
      }
      inFlightRef.current.add(tabId);
      const epoch = epochRef.current;
      patchTab(tabId, { status: "connecting", error: null, reason: null });

      try {
        const outcome = await withVaultUnlock(() =>
          serverConnect(profileId, handle.term.cols, handle.term.rows, false)
        );
        if (
          disposedRef.current ||
          epoch !== epochRef.current ||
          !tabsRef.current.some((tab) => tab.id === tabId)
        ) {
          void serverDisconnect(outcome.sessionId).catch(() => {});
          return;
        }
        sessionByTabRef.current.set(tabId, outcome.sessionId);
        tabBySessionRef.current.set(outcome.sessionId, tabId);
        patchTab(tabId, {
          sessionId: outcome.sessionId,
          status: "ready",
          error: null,
          reason: null,
        });
        applyAutoWrap(tabId);
      } catch (failure) {
        if (disposedRef.current || epoch !== epochRef.current) return;
        patchTab(tabId, { status: "failed", error: failure });
        onErrorRef.current?.(failure);

        const code = serverErrorCode(failure);
        if (code === "host-key-unknown" || code === "host-key-mismatch") {
          awaitingTabRef.current = tabId;
          onHostKeyRef.current?.(
            hostKeyRequest(failure, profileId, handle.term.cols, handle.term.rows)
          );
        }
      } finally {
        inFlightRef.current.delete(tabId);
      }
    },
    [applyAutoWrap, patchTab, profileId]
  );

  const cancelFocus = useCallback(() => {
    const target = focus.cancel();
    if (target?.displayId)
      void serverAgentShellPresented(target.sessionId, target.displayId, false).catch(() => {});
  }, [focus]);

  const selectTab = useCallback(
    (id: string) => {
      if (id !== activeTabId) cancelFocus();
      setActiveTabId(id);
    },
    [activeTabId, cancelFocus]
  );

  const addTab = useCallback(() => {
    seqRef.current += 1;
    const tab = makeShellTab(seqRef.current);
    setTabs((prev) => [...prev, tab]);
    selectTab(tab.id);
  }, [selectTab]);

  useLayoutEffect(() => {
    if (agentTarget && focus.matches(agentTarget)) return;
    cancelFocus();
    focus.request(agentTarget);
    if (agentTarget && tabBySessionRef.current.has(agentTarget.sessionId)) {
      focus.select(agentTarget.sessionId, true);
      setActiveTabId(`agent-${agentTarget.sessionId}`);
    }
  }, [agentTarget, focus, cancelFocus]);

  useLayoutEffect(() => {
    if (wasActive.current && !active) cancelFocus();
    wasActive.current = active;
  }, [active, cancelFocus]);

  const { sessions, remove, replace, error, listening } = useServerAgentShells(profileId, {
    targetId: agentTarget?.sessionId,
    initialized(hasAgents) {
      setInitialized(true);
      if (!hasAgents && !agentTarget && seqRef.current === 0) addTab();
    },
    update(agent, select) {
      const { sessionId } = agent;
      const id = `agent-${sessionId}`;
      sessionByTabRef.current.set(id, sessionId);
      tabBySessionRef.current.set(sessionId, id);
      setTabs((prev) =>
        prev.some((tab) => tab.id === id)
          ? prev.map((tab) => (tab.id === id && tab.kind === "agent" ? { ...tab, agent } : tab))
          : [
              ...prev,
              { id, kind: "agent", agent, sessionId, status: "ready", reason: null, error: null },
            ]
      );
      if (focus.select(sessionId, select)) {
        setActiveTabId(id);
        onAgentFocus?.();
      }
    },
    exit(sessionId, reason) {
      // Keep the scrollback until dismissed. Exit and closed can arrive in either order.
      const id = tabBySessionRef.current.get(sessionId) ?? `agent-${sessionId}`;
      if (focus.pending === sessionId) cancelFocus();
      tabBySessionRef.current.delete(sessionId);
      sessionByTabRef.current.delete(id);
      setTabs((prev) =>
        prev.map((tab) => {
          if (tab.id !== id) return tab;
          const ended = { ...tab, status: "exited" as const, reason: reason ?? tab.reason };
          return ended.kind === "agent"
            ? { ...ended, agent: { ...ended.agent, takeover: false, pendingApproval: null } }
            : ended;
        })
      );
    },
    output({ sessionId, data }) {
      const id = tabBySessionRef.current.get(sessionId);
      if (!id) return;
      const pane = panesRef.current.get(id);
      const bytes = base64ToBytes(data);
      if (pane) pane.write(bytes);
      else {
        const queue = earlyOutput.current.get(id) ?? [];
        queue.push(bytes);
        earlyOutput.current.set(id, queue);
      }
    },
  });

  // Live-apply the auto-wrap preference to every open shell.
  useEffect(() => {
    panesRef.current.forEach((handle) => {
      handle.write(prefs.autoWrap ? AUTO_WRAP_ON : AUTO_WRAP_OFF);
    });
  }, [prefs.autoWrap]);

  const sendData = useCallback((tabId: string, data: string) => {
    const sessionId = sessionByTabRef.current.get(tabId);
    if (sessionId) void serverWrite(sessionId, ENCODER.encode(data)).catch(() => {});
  }, []);

  const sendResize = useCallback((tabId: string, { cols, rows }: TerminalSize) => {
    const sessionId = sessionByTabRef.current.get(tabId);
    if (sessionId) void serverResize(sessionId, cols, rows).catch(() => {});
  }, []);

  const closeTab = useCallback(
    (tabId: string) => {
      const sessionId = sessionByTabRef.current.get(tabId);
      sessionByTabRef.current.delete(tabId);
      if (sessionId) tabBySessionRef.current.delete(sessionId);
      earlyOutput.current.delete(tabId);
      panesRef.current.delete(tabId);
      inFlightRef.current.delete(tabId);
      if (awaitingTabRef.current === tabId) awaitingTabRef.current = null;
      if (sessionId) {
        if (sessions.current.has(sessionId)) remove(sessionId);
        void closeSession(tabId, sessionId).catch(() => {});
      }

      setTabs((prev) => prev.filter((tab) => tab.id !== tabId));
      setActiveTabId((current) => {
        if (current !== tabId) return current;
        const previous = tabsRef.current;
        const index = previous.findIndex((tab) => tab.id === tabId);
        const next = previous.filter((tab) => tab.id !== tabId);
        return next[Math.min(index, next.length - 1)]?.id ?? null;
      });
    },
    [remove, sessions]
  );

  const reconnectTab = useCallback(
    (tabId: string) => {
      const sessionId = sessionByTabRef.current.get(tabId);
      sessionByTabRef.current.delete(tabId);
      if (sessionId) tabBySessionRef.current.delete(sessionId);
      void connectTab(tabId);
    },
    [connectTab]
  );

  const adoptConnection = useCallback(
    (outcome: ConnectOutcome) => {
      const tabId = awaitingTabRef.current;
      awaitingTabRef.current = null;
      if (!tabId || !tabsRef.current.some((tab) => tab.kind === "user" && tab.id === tabId)) {
        void serverDisconnect(outcome.sessionId).catch(() => {});
        return;
      }
      sessionByTabRef.current.set(tabId, outcome.sessionId);
      tabBySessionRef.current.set(outcome.sessionId, tabId);
      patchTab(tabId, {
        sessionId: outcome.sessionId,
        status: "ready",
        error: null,
        reason: null,
      });
      applyAutoWrap(tabId);
    },
    [applyAutoWrap, patchTab]
  );

  const disconnectAll = useCallback(async () => {
    epochRef.current += 1;
    awaitingTabRef.current = null;
    const channels = [...sessionByTabRef.current];
    for (const id of sessions.current.keys()) remove(id);
    sessionByTabRef.current.clear();
    tabBySessionRef.current.clear();
    await Promise.allSettled(channels.map(([tabId, id]) => closeSession(tabId, id)));
    await Promise.allSettled([serverConnectionClose(profileId)]);
    setTabs((prev) =>
      prev.map((tab) =>
        tab.kind === "agent"
          ? tab
          : {
              ...tab,
              sessionId: null,
              status: "idle" as ShellStatus,
              reason: null,
              error: null,
            }
      )
    );
  }, [profileId, remove, sessions]);

  const reconnectAll = useCallback(() => {
    tabsRef.current.forEach((tab) => {
      if (tab.kind === "user" && !sessionByTabRef.current.has(tab.id)) void connectTab(tab.id);
    });
  }, [connectTab]);

  useEffect(() => {
    exposeRef.current?.({ disconnectAll, reconnectAll, adoptConnection });
    return () => exposeRef.current?.(null);
  }, [disconnectAll, reconnectAll, adoptConnection]);

  // Report the profile's aggregate state up to the server tab.
  useEffect(() => {
    const states = tabs.map((tab) => tab.status);
    const state: ConnectionState = states.includes("ready")
      ? "ready"
      : states.includes("connecting")
        ? "connecting"
        : states.includes("failed") || states.includes("exited")
          ? "failed"
          : "idle";
    onStateChangeRef.current?.(state);
  }, [tabs]);

  const describe = (failure: unknown) => {
    const key = serverErrorCodeKey(failure);
    return key ? t(key, { defaultValue: errorText(failure) }) : errorText(failure);
  };

  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? null;
  const visibleAgent =
    active && listening && activeTab?.kind === "agent" && activeTab.status === "ready"
      ? activeTab.id
      : null;
  useEffect(() => {
    if (!visibleAgent) return;
    const pane = panesRef.current.get(visibleAgent);
    if (!pane) return;
    pane.fit();
    sendResize(visibleAgent, pane.term);
  }, [visibleAgent, sendResize]);

  useLayoutEffect(() => {
    if (
      !agentTarget?.displayId ||
      !focus.matches(agentTarget) ||
      visibleAgent !== `agent-${agentTarget.sessionId}`
    )
      return;
    const { sessionId, displayId } = agentTarget;
    return confirmTerminalDisplay(
      () => {
        const el = panesRef.current.get(visibleAgent)?.term.element;
        return (
          focus.matches(agentTarget) &&
          sessionByTabRef.current.get(visibleAgent) === sessionId &&
          sessions.current.has(sessionId) &&
          !!el?.isConnected &&
          el.clientWidth > 0 &&
          el.clientHeight > 0
        );
      },
      (shown) => {
        if (!focus.matches(agentTarget)) return;
        if (!shown) return cancelFocus();
        void serverAgentShellPresented(sessionId, displayId, true).catch((failure) => {
          onErrorRef.current?.(failure);
        });
      }
    );
  }, [agentTarget, sessions, visibleAgent, focus, cancelFocus]);
  const [statusOpen, setStatusOpen] = useState(false);
  useEffect(() => {
    setStatusOpen(false);
  }, [activeTabId, activeTab?.status]);
  const statusEnded =
    activeTab?.kind === "user" && (activeTab.status === "exited" || activeTab.status === "failed");
  const statusText = activeTab
    ? activeTab.status === "failed"
      ? describe(activeTab.error)
      : activeTab.status === "exited"
        ? activeTab.reason?.trim() || t("servers.window.disconnected")
        : ""
    : "";

  return (
    <div className="flex h-full min-h-0 flex-col">
      <SessionTabStrip
        items={tabs.map((tab) => ({
          id: tab.id,
          label:
            tab.kind === "agent"
              ? tab.agent.title
              : `${t("servers.window.shell", { defaultValue: "Shell" })} ${tab.seq}`,
          closeLabel:
            tab.kind === "agent"
              ? t("servers.window.closeTab", { name: tab.agent.title })
              : t("servers.window.closeShell", {
                  number: tab.seq,
                  defaultValue: "Close Shell {{number}}",
                }),
          controlsId: `shell-pane-${tab.id}`,
        }))}
        activeId={activeTabId}
        onSelect={selectTab}
        onClose={closeTab}
        onAdd={initialized ? addTab : undefined}
        addLabel={t("servers.window.newShell", { defaultValue: "New shell" })}
        heightClass="h-8"
        tabHeightClass="h-6"
      />

      {error != null && (
        <p role="alert" className="text-destructive px-3 py-1 text-xs">
          {describe(error)}
        </p>
      )}
      {activeTab?.kind === "agent" && (
        <AgentOverlay
          key={activeTab.id}
          session={activeTab.agent}
          ended={activeTab.status === "exited"}
          reason={activeTab.reason}
          replace={replace}
        />
      )}
      {statusEnded && activeTab && (
        <div className="border-border bg-card flex shrink-0 items-start gap-2 border-b px-2 py-1 text-xs">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span role="status" aria-live="polite" className="sr-only">
            {statusText}
          </span>
          <button
            type="button"
            className="focus-visible:outline-foreground min-w-0 flex-1 text-left focus-visible:outline-2 focus-visible:outline-offset-2"
            aria-expanded={statusOpen}
            aria-controls={`shell-status-${activeTab.id}`}
            title={statusText}
            onClick={() => setStatusOpen((open) => !open)}
          >
            {statusOpen ? (
              <span
                id={`shell-status-${activeTab.id}`}
                className="block max-h-24 overflow-y-auto break-words whitespace-pre-wrap"
              >
                {statusText}
              </span>
            ) : (
              <span className="block truncate">{statusText}</span>
            )}
          </button>
          <Button
            size="sm"
            variant="secondary"
            className="shrink-0"
            disabled={activeTab.status === "connecting"}
            onClick={() => reconnectTab(activeTab.id)}
          >
            {activeTab.status === "connecting" ? (
              <Loader2 className="animate-spin" />
            ) : (
              <RefreshCw />
            )}
            {t("servers.window.reconnect")}
          </Button>
        </div>
      )}

      <div className="relative min-h-0 flex-1">
        {tabs.map((tab) => {
          const visible = tab.id === activeTabId;
          return (
            <div
              key={tab.id}
              id={`shell-pane-${tab.id}`}
              className={cn("absolute inset-0", !visible && "hidden")}
            >
              <XtermHost
                theme={theme}
                fontFamily={prefs.fontFamily}
                fallbackFontFamily={prefs.fallbackFontFamily}
                fontSize={prefs.fontSize}
                lineHeight={prefs.lineHeight}
                columnWidth={prefs.columnWidth}
                fontWeight={prefs.fontWeight}
                fontWeightBold={prefs.fontWeightBold}
                tabStopWidth={prefs.tabStopWidth}
                highlightCurrentLine={prefs.highlightCurrentLine}
                active={active && visible}
                autoFocus
                focusOnActivate={false}
                expose={(handle) => {
                  if (handle) {
                    panesRef.current.set(tab.id, handle);
                    if (tab.kind === "user") void connectTab(tab.id);
                    else {
                      applyAutoWrap(tab.id);
                      earlyOutput.current.get(tab.id)?.forEach((bytes) => handle.write(bytes));
                      earlyOutput.current.delete(tab.id);
                    }
                  } else {
                    panesRef.current.delete(tab.id);
                  }
                }}
                onData={(data) => {
                  if (
                    tab.kind === "user" ||
                    sessions.current.get(tab.agent.sessionId)?.takeover === true
                  )
                    sendData(tab.id, data);
                }}
                onResize={(size) => {
                  if (tab.kind === "user" || visibleAgent === tab.id) sendResize(tab.id, size);
                }}
              />
            </div>
          );
        })}

        {initialized && tabs.length === 0 && (
          <div className="flex h-full flex-col items-center justify-center gap-3">
            <p className="text-muted-foreground text-xs">{t("servers.window.disconnected")}</p>
            <Button variant="secondary" size="sm" onClick={addTab}>
              <Plus className="size-4" />
              {t("servers.window.newShell", { defaultValue: "New shell" })}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
