// Install state for the AI config sync page.
//
// Frozen shape for the W2 install panel: `{ loading, error, data, refresh }`.
// A0 only freezes the hook; the selection and materialization flow lands with
// W2, and the panel calls the typed `agentSyncInstall` / `agentSyncUninstall`
// wrappers directly until then.

import { useCallback } from "react";
import type { AgentSyncActionError, InstallOutcome } from "@/commands";

export type AgentSyncInstallState = {
  loading: boolean;
  error: AgentSyncActionError | null;
  data: InstallOutcome | null;
  refresh: () => void;
};

export function useAgentSyncInstall(): AgentSyncInstallState {
  const refresh = useCallback(() => {
    // The install action flow is owned by the W2 install panel; this hook only
    // reserves the shared shape until then.
  }, []);

  return { loading: false, error: null, data: null, refresh };
}
