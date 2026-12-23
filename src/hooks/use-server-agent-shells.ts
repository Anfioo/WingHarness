import { useCallback, useEffect, useRef, useState } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { serverAgentShellList } from "@/commands/services/servers";
import type {
  AgentSessionEvent,
  AgentShellSession,
  ServerExitEvent,
  ServerOutputEvent,
} from "@/commands/services/servers/types";
import { SERVER_WINDOW_LABEL } from "@/lib/servers/windows";

type Handlers = {
  update: (session: AgentShellSession, select: boolean) => void;
  exit: (id: string, reason?: string | null) => void;
  output: (event: ServerOutputEvent) => void;
  initialized: (hasAgents: boolean) => void;
  targetId?: string;
};

/** Install output routing before exposing any AI terminal to the resize/ready handshake. */
export function useServerAgentShells(profileId: string, handlers: Handlers) {
  const callbacks = useRef(handlers);
  useEffect(() => {
    callbacks.current = handlers;
  });
  const sessions = useRef(new Map<string, AgentShellSession>());
  const ended = useRef(new Set<string>());
  const [error, setError] = useState<unknown>(null);
  const [listening, setListening] = useState(false);

  const remove = useCallback((id: string, reason?: string | null) => {
    ended.current.add(id);
    sessions.current.delete(id);
    callbacks.current.exit(id, reason);
  }, []);

  const upsert = useCallback(
    (session: AgentShellSession, select = false) => {
      const { sessionId: id, pendingApproval } = session;
      if (session.profileId !== profileId || ended.current.has(id)) return;
      const previous = sessions.current.get(id);
      sessions.current.set(id, session);
      callbacks.current.update(
        session,
        select ||
          !previous ||
          (!!pendingApproval && previous.pendingApproval?.requestId !== pendingApproval.requestId)
      );
    },
    [profileId]
  );

  // A response to a UI action may race a newer state event or a close.
  const replace = useCallback(
    (previous: AgentShellSession, next: AgentShellSession) => {
      if (
        sessions.current.get(previous.sessionId) === previous &&
        previous.sessionId === next.sessionId
      )
        upsert(next);
    },
    [upsert]
  );

  useEffect(() => {
    let disposed = false;
    const subscriptions: UnlistenFn[] = [];
    const live = sessions.current;
    const closed = ended.current;
    const target = { target: SERVER_WINDOW_LABEL };
    const subscribe = async (registration: Promise<UnlistenFn>) => {
      const stop = await registration;
      if (disposed) stop();
      else subscriptions.push(stop);
    };
    const start = async () => {
      const results = await Promise.allSettled([
        subscribe(
          listen<ServerOutputEvent>(
            "server:output",
            ({ payload }) => {
              if (!disposed) callbacks.current.output(payload);
            },
            target
          )
        ),
        subscribe(
          listen<ServerExitEvent>(
            "server:exit",
            ({ payload }) => {
              if (disposed) return;
              if (live.has(payload.sessionId)) remove(payload.sessionId, payload.reason);
              else callbacks.current.exit(payload.sessionId, payload.reason);
            },
            target
          )
        ),
        subscribe(
          listen<AgentSessionEvent>(
            "server:agent-session",
            ({ payload: { action, session } }) => {
              if (disposed || session.profileId !== profileId) return;
              if (action === "closed") remove(session.sessionId);
              else if (action === "opened") upsert(live.get(session.sessionId) ?? session, true);
            },
            target
          )
        ),
        subscribe(
          listen<AgentShellSession>(
            "server:agent-state",
            ({ payload }) => {
              if (!disposed) upsert(payload);
            },
            target
          )
        ),
      ]);
      if (disposed) return;
      const failed = results.find((result) => result.status === "rejected");
      if (failed) setError(failed.reason);
      else setListening(true);
      try {
        const list = await serverAgentShellList();
        if (disposed) return;
        // Events beat the snapshot. Restore pending requests last, newest first in focus.
        const restored = list
          .filter(
            (s) => s.profileId === profileId && !live.has(s.sessionId) && !closed.has(s.sessionId)
          )
          .sort(
            (a, b) => Number(!!a.pendingApproval) - Number(!!b.pendingApproval) || a.seq - b.seq
          );
        const focus = live.size || callbacks.current.targetId ? undefined : restored.at(-1);
        for (const session of restored) {
          live.set(session.sessionId, session);
          callbacks.current.update(session, session === focus);
        }
      } catch (failure) {
        if (!disposed) setError(failure);
      } finally {
        if (!disposed) callbacks.current.initialized(live.size > 0 || closed.size > 0);
      }
    };
    void start();
    return () => {
      disposed = true;
      subscriptions.forEach((stop) => stop());
      live.clear();
      closed.clear();
    };
  }, [profileId, remove, upsert]);
  return { sessions, remove, replace, error, listening };
}
