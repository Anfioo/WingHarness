import { useCallback, useEffect, useRef, useState } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { AlertTriangle, Loader2, RefreshCw, Server } from "lucide-react";
import {
  serverAgentShellList,
  serverAgentShellSubscribe,
  serverConnectionClose,
  serverProfilesList,
} from "@/commands/services/servers";
import type {
  AgentTarget,
  ConnectionState,
  ServerProfile,
  SftpChange,
} from "@/commands/services/servers/types";
import { SessionTabStrip } from "@/components/terminal/session-tab-strip";
import { SftpChangeDialog } from "@/components/servers/sftp/change-approval-dialog";
import { TitleBar } from "@/components/title-bar";
import { Button } from "@/components/ui/button";
import { VaultUnlockDialog } from "@/components/vault/vault-unlock-dialog";
import { WindowFrame } from "@/components/window-frame";
import { useDialogFocusRestore } from "@/hooks/use-dialog-focus-restore";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { errorText } from "@/lib/servers/format";
import {
  SERVER_WINDOW_LABEL,
  SERVER_OPEN_PROFILE_EVENT,
  type ServerOpenProfilePayload,
} from "@/lib/servers/windows";
import { cn } from "@/lib/utils";
import { dispatchAgentMessage } from "@/hooks/use-server-agent-shells";
import { ServerTab } from "./server-tab";

const STATE_DOT: Record<ConnectionState, string> = {
  idle: "bg-muted-foreground/50",
  connecting: "bg-amber-500 animate-pulse",
  ready: "bg-emerald-500",
  failed: "bg-destructive",
};

/**
 * The one server manager window: a tab per open server, each holding its own
 * terminal / XFTP view.
 *
 * Opening the same profile again only focuses its tab (one connection, one set
 * of panes). Closing a tab closes that profile's connection; closing the window
 * closes every open profile's connection before the window is destroyed.
 */
export default function ServerWindow() {
  const { t } = useAppTranslation();
  useDialogFocusRestore();

  const [profiles, setProfiles] = useState<Record<string, ServerProfile>>({});
  const [openIds, setOpenIds] = useState<string[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [states, setStates] = useState<Record<string, ConnectionState>>({});
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadingProfiles, setLoadingProfiles] = useState(true);
  const [profilesLoaded, setProfilesLoaded] = useState(false);

  const openIdsRef = useRef<string[]>([]);
  useEffect(() => {
    openIdsRef.current = openIds;
  }, [openIds]);

  const [targets, setTargets] = useState<Record<string, AgentTarget | undefined>>({});
  const [changes, setChanges] = useState<SftpChange[]>([]);
  const touched = useRef(new Set<string>());
  const loadVersion = useRef(0);
  const bootedRef = useRef(false);
  const closingRef = useRef(false);

  const loadProfiles = useCallback(async () => {
    const version = ++loadVersion.current;
    setLoadingProfiles(true);
    try {
      const view = await serverProfilesList();
      if (version !== loadVersion.current) return;
      setProfiles(Object.fromEntries(view.profiles.map((profile) => [profile.id, profile])));
      setLoadError(null);
      setProfilesLoaded(true);
    } catch (failure) {
      if (version === loadVersion.current) setLoadError(errorText(failure));
    } finally {
      if (version === loadVersion.current) setLoadingProfiles(false);
    }
  }, []);

  const openProfile = useCallback(
    (profileId: string, sessionId?: string, restore = false, displayId?: string) => {
      if (!profileId || closingRef.current) return;
      if (restore && touched.current.has(profileId)) return;
      touched.current.add(profileId);
      setTargets((prev) => ({
        ...prev,
        [profileId]: sessionId ? { sessionId, displayId } : undefined,
      }));
      setOpenIds((prev) => (prev.includes(profileId) ? prev : [...prev, profileId]));
      setActiveId((current) => (restore ? (current ?? profileId) : profileId));
    },
    []
  );

  useEffect(() => {
    if (bootedRef.current) return;
    bootedRef.current = true;
    void loadProfiles();
    const params = new URLSearchParams(window.location.search);
    const initial = params.get("profile");
    if (initial) openProfile(initial, params.get("sessionId") || undefined);
  }, [loadProfiles, openProfile]);

  useEffect(() => {
    let disposed = false;
    const stops: UnlistenFn[] = [];
    const closed = new Set<string>();
    const pending = new Map<string, string>();
    const subscribe = async <T,>(name: string, receive: (payload: T) => void) => {
      const stop = await listen<T>(
        name,
        ({ payload }) => {
          if (!disposed) receive(payload);
        },
        { target: SERVER_WINDOW_LABEL }
      );
      if (disposed) stop();
      else stops.push(stop);
    };
    const focus = ({ profileId, sessionId }: ServerOpenProfilePayload & { sessionId?: string }) => {
      if (typeof profileId !== "string" || !profileId || (sessionId && closed.has(sessionId)))
        return;
      openProfile(profileId, sessionId);
      void loadProfiles();
    };
    const start = async () => {
      await Promise.all([
        serverAgentShellSubscribe((message) => {
          if (disposed) return;
          if (message.kind === "focus") {
            const { profileId, sessionId, displayId } = message.payload;
            if (!closed.has(sessionId)) openProfile(profileId, sessionId, false, displayId);
            return;
          }
          if (message.kind === "change") {
            const change = message.payload;
            setChanges((previous) => {
              const next = previous.filter((item) => item.requestId !== change.requestId);
              next.push(change);
              next.sort((left, right) => left.requestedAt - right.requestedAt);
              return next;
            });
            openProfile(change.profileId);
            return;
          }
          if (message.kind === "changeDone") {
            const { requestId } = message.payload;
            setChanges((previous) => previous.filter((item) => item.requestId !== requestId));
            return;
          }
          dispatchAgentMessage(message);
          if (message.kind === "session") {
            const { action, session } = message.payload;
            if (action === "opened") focus(session);
            else {
              closed.add(session.sessionId);
              pending.delete(session.sessionId);
              setTargets((prev) =>
                prev[session.profileId]?.sessionId === session.sessionId
                  ? { ...prev, [session.profileId]: undefined }
                  : prev
              );
            }
          } else if (message.kind === "state") {
            const session = message.payload;
            const request = session.pendingApproval?.requestId;
            if (!request) pending.delete(session.sessionId);
            else if (pending.get(session.sessionId) !== request) {
              pending.set(session.sessionId, request);
              focus(session);
            }
          }
        }),
        subscribe<ServerOpenProfilePayload>(SERVER_OPEN_PROFILE_EVENT, ({ profileId }) =>
          focus({ profileId })
        ),
      ]);
      if (disposed) return;
      const sessions = await serverAgentShellList();
      if (disposed) return;
      // A late snapshot must not replace a URL, a live request or a user close.
      sessions.sort(
        (a, b) =>
          Number(!!b.pendingApproval) - Number(!!a.pendingApproval) || b.startedAt - a.startedAt
      );
      for (const session of sessions) {
        if (!closed.has(session.sessionId)) openProfile(session.profileId, session.sessionId, true);
      }
      if (sessions.length) void loadProfiles();
      closed.clear();
    };
    void start().catch((failure) => {
      if (!disposed) setLoadError(errorText(failure));
    });
    return () => {
      disposed = true;
      stops.forEach((stop) => stop());
    };
  }, [loadProfiles, openProfile]);

  const closeProfile = useCallback((profileId: string) => {
    touched.current.add(profileId);
    setTargets((prev) => ({ ...prev, [profileId]: undefined }));
    setOpenIds((prev) => prev.filter((id) => id !== profileId));
    setActiveId((current) => {
      if (current !== profileId) return current;
      const order = openIdsRef.current;
      const index = order.indexOf(profileId);
      const next = order.filter((id) => id !== profileId);
      return next[Math.min(index, next.length - 1)] ?? null;
    });
    setStates((prev) => {
      if (!(profileId in prev)) return prev;
      const next = { ...prev };
      delete next[profileId];
      return next;
    });
    void serverConnectionClose(profileId).catch(() => {});
  }, []);

  const handleState = useCallback((profileId: string, state: ConnectionState) => {
    setStates((prev) => (prev[profileId] === state ? prev : { ...prev, [profileId]: state }));
  }, []);

  // Closing the window must not leave connections (and their shell channels)
  // behind. The backend closes everything on app exit as well, but the window
  // can be closed long before the app is.
  useEffect(() => {
    const appWindow = getCurrentWebviewWindow();
    let unlisten: UnlistenFn | undefined;

    void appWindow
      .onCloseRequested(async (event) => {
        if (closingRef.current) return;
        closingRef.current = true;
        event.preventDefault();
        await Promise.allSettled(
          openIdsRef.current.map((profileId) => serverConnectionClose(profileId))
        );
        await appWindow.destroy();
      })
      .then((fn) => {
        unlisten = fn;
      });

    const flush = () => {
      openIdsRef.current.forEach((profileId) => {
        void serverConnectionClose(profileId).catch(() => {});
      });
    };
    window.addEventListener("beforeunload", flush);

    return () => {
      unlisten?.();
      window.removeEventListener("beforeunload", flush);
    };
  }, []);

  return (
    <WindowFrame
      titleBar={<TitleBar title={t("servers.window.title")} showPin />}
      contentClassName="flex flex-1 flex-col overflow-hidden"
    >
      <div className="flex min-h-0 flex-1 flex-col">
        {openIds.length > 0 && (
          <SessionTabStrip
            items={openIds.map((profileId) => {
              const state = states[profileId] ?? "idle";
              const name = profiles[profileId]?.name ?? profileId;
              const stateText = t(`servers.connection.${state}`);
              return {
                id: profileId,
                label: name,
                description: stateText,
                closeLabel: t("servers.window.closeTab", {
                  name,
                  defaultValue: "Close {{name}}",
                }),
                controlsId: `server-pane-${profileId}`,
                leading: (
                  <span
                    className={cn("size-1.5 shrink-0 rounded-full", STATE_DOT[state])}
                    aria-hidden="true"
                    title={stateText}
                  />
                ),
              };
            })}
            activeId={activeId}
            onSelect={setActiveId}
            onClose={closeProfile}
            hideAdd
          />
        )}

        {openIds.length === 0 ? (
          <div className="text-muted-foreground flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center text-sm">
            <Server className="size-8" />
            <p className="text-foreground font-medium">{t("servers.window.empty.title")}</p>
            <p className="max-w-md">{t("servers.window.empty.description")}</p>
          </div>
        ) : (
          <div className="relative min-h-0 flex-1">
            {openIds.map((profileId) => {
              const profile = profiles[profileId];
              return (
                <div
                  key={profileId}
                  id={`server-pane-${profileId}`}
                  className={cn("absolute inset-0", profileId !== activeId && "hidden")}
                >
                  {profile ? (
                    <ServerTab
                      profile={profile}
                      agentTarget={targets[profileId]}
                      active={profileId === activeId}
                      onStateChange={handleState}
                    />
                  ) : (
                    <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
                      {loadError ? (
                        <AlertTriangle className="size-6 shrink-0" />
                      ) : loadingProfiles || !profilesLoaded ? (
                        <Loader2 className="text-muted-foreground size-6 animate-spin" />
                      ) : (
                        <Server className="text-muted-foreground size-6" />
                      )}
                      <p className="text-foreground max-w-md text-sm font-medium break-words">
                        {loadError
                          ? t("servers.window.profileLoadFailed", {
                              defaultValue: "Could not load this server.",
                            })
                          : loadingProfiles || !profilesLoaded
                            ? t("servers.window.loading", { defaultValue: "Loading server…" })
                            : t("servers.window.profileMissing", {
                                defaultValue: "This server no longer exists.",
                              })}
                      </p>
                      {loadError ? (
                        <p className="text-muted-foreground max-w-md text-xs break-words">
                          {loadError}
                        </p>
                      ) : null}
                      {!loadingProfiles && (loadError || profilesLoaded) ? (
                        <div className="flex flex-wrap items-center justify-center gap-2">
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={loadingProfiles}
                            onClick={() => void loadProfiles()}
                          >
                            <RefreshCw className={loadingProfiles ? "animate-spin" : undefined} />
                            {t("servers.window.reload", { defaultValue: "Reload" })}
                          </Button>
                          <Button variant="ghost" size="sm" onClick={() => closeProfile(profileId)}>
                            {t("servers.window.closeTabAction", {
                              defaultValue: "Close tab",
                            })}
                          </Button>
                        </div>
                      ) : null}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
      {changes.length > 0 && <SftpChangeDialog change={changes[0]} queued={changes.length - 1} />}
      <VaultUnlockDialog />
    </WindowFrame>
  );
}
