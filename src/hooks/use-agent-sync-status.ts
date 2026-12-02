// Status for the AI config sync page.
//
// Frozen shape for the page shell and the W1 global tab: `{ loading, error,
// data, refresh }`. The backend is a stub during A0, so `error` stays on
// `not-implemented` until the asset engine lands.

import { useCallback, useEffect, useState } from "react";
import {
  agentSyncStatus,
  isAgentSyncError,
  type AgentSyncActionError,
  type AgentSyncStatus,
} from "@/commands";

export type AgentSyncStatusState = {
  loading: boolean;
  /** The translated error code, or `null` while the last load succeeded. */
  error: AgentSyncActionError | null;
  data: AgentSyncStatus | null;
  refresh: () => void;
};

export function useAgentSyncStatus(): AgentSyncStatusState {
  const [data, setData] = useState<AgentSyncStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<AgentSyncActionError | null>(null);
  const [loadTicket, setLoadTicket] = useState(0);

  const refresh = useCallback(() => setLoadTicket((ticket) => ticket + 1), []);

  useEffect(() => {
    let disposed = false;
    setLoading(true);
    setError(null);

    agentSyncStatus()
      .then((status) => {
        if (!disposed) setData(status);
      })
      .catch((cause: unknown) => {
        if (disposed) return;
        console.error("Failed to load the agent-sync status:", cause);
        setError(isAgentSyncError(cause) ? cause.code : "unknown");
      })
      .finally(() => {
        if (!disposed) setLoading(false);
      });

    return () => {
      disposed = true;
    };
  }, [loadTicket]);

  return { loading, error, data, refresh };
}
