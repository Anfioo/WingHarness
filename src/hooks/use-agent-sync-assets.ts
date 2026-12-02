// Asset list for the AI config sync page.
//
// Frozen shape for the W1 global tab: `{ loading, error, data, refresh }`. The
// list is `null` until the first successful load, so the page can distinguish
// "not loaded yet" from a repository that holds no assets.

import { useCallback, useEffect, useState } from "react";
import {
  agentSyncAssets,
  isAgentSyncError,
  type AgentSyncActionError,
  type AssetSummary,
} from "@/commands";

export type AgentSyncAssetsState = {
  loading: boolean;
  error: AgentSyncActionError | null;
  data: AssetSummary[] | null;
  refresh: () => void;
};

export function useAgentSyncAssets(): AgentSyncAssetsState {
  const [data, setData] = useState<AssetSummary[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<AgentSyncActionError | null>(null);
  const [loadTicket, setLoadTicket] = useState(0);

  const refresh = useCallback(() => setLoadTicket((ticket) => ticket + 1), []);

  useEffect(() => {
    let disposed = false;
    setLoading(true);
    setError(null);

    agentSyncAssets()
      .then((assets) => {
        if (!disposed) setData(assets);
      })
      .catch((cause: unknown) => {
        if (disposed) return;
        console.error("Failed to load the agent-sync assets:", cause);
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
