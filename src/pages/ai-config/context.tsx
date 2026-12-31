// One data source for every tab on the AI config sync page.
//
// The status, the asset list, the scan index, the active tab and the install
// selection are page-level state: the repo strip, the asset workspace, the
// install tab, the decision tab and the installed list all read the same
// instances. A refresh anywhere refreshes the page once, and an error is shown
// once instead of in every card.
//
// The `agent-sync:*` event subscriptions also live here; the page shell only
// composes the header and the tabs.

import { listen } from "@tauri-apps/api/event";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import {
  AGENT_SYNC_PUBLISH_EVENT,
  AGENT_SYNC_STATUS_EVENT,
  AGENT_SYNC_SYNC_EVENT,
  agentSyncScanIndex,
  isAgentSyncError,
  type AgentSyncActionError,
  type AgentSyncPublishEvent,
  type AgentSyncStatusEvent,
  type AgentSyncSyncEvent,
  type AssetSummary,
  type ScanIndex,
} from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useAgentSyncAssets, type AgentSyncAssetsState } from "@/hooks/use-agent-sync-assets";
import { useAgentSyncStatus, type AgentSyncStatusState } from "@/hooks/use-agent-sync-status";
import { useRouter } from "@/lib/router";

const SYNC_STEP_KEYS: Record<string, string> = {
  pulled: "agent-sync.events.pulled",
  "up-to-date": "agent-sync.events.upToDate",
  "needs-confirm": "agent-sync.events.needsConfirm",
};

export type AgentSyncScanState = {
  data: ScanIndex | null;
  loading: boolean;
  error: AgentSyncActionError | null;
  errorDetail: string | null;
  refresh: () => void;
  /** Replaces the cached index after a scan or an ignore. */
  apply: (index: ScanIndex | null) => void;
};

/** Optional project context a workspace hands to the install tab. */
export type InstallPreset = {
  /** The project whose store the assets came from. */
  sourceProjectId?: string | null;
  /** The project the install should target. */
  targetProjectId?: string | null;
};

export type AgentSyncPageState = {
  status: AgentSyncStatusState;
  assets: AgentSyncAssetsState;
  scan: AgentSyncScanState;
  /** The latest `agent-sync:*` message, shown in the repo strip. */
  activity: string | null;
  /** Increments on every sync event so the project store cards re-read. */
  syncTick: number;
  /** Refreshes the status, the assets and the scan index together. */
  refreshAll: () => void;
  /** True while an explicit header refresh is still waiting on any of its three reads. */
  refreshingAll: boolean;
  /** The active tab id; the workspace and dialogs navigate through this. */
  tab: string;
  setTab: (tab: string) => void;
  /** True when the install tab must show only the built-in source. */
  builtinSource: boolean;
  /** The assets picked in the install tab; survives switching tabs. */
  installSelection: AssetSummary[];
  setInstallSelection: Dispatch<SetStateAction<AssetSummary[]>>;
  /** The project preselected as the install source; `null` means global. */
  installSourceProjectId: string | null;
  /** The project preselected as the install target; `null` means global. */
  installTargetProjectId: string | null;
  /** Switches to the install tab with the given assets preselected. */
  openInstall: (selection: AssetSummary[], preset?: InstallPreset) => void;
};

const AgentSyncPageContext = createContext<AgentSyncPageState | null>(null);

export function AgentSyncPageProvider({ children }: { children: ReactNode }) {
  const { t } = useAppTranslation();
  const { search } = useRouter();
  const params = new URLSearchParams(search);
  const builtinSource = params.get("source") === "builtin";
  const initialTab = params.get("tab") === "install" && builtinSource ? "install" : "global";
  const status = useAgentSyncStatus();
  const assets = useAgentSyncAssets();
  const { refresh: refreshStatus } = status;
  const { refresh: refreshAssets } = assets;

  const [scanData, setScanData] = useState<ScanIndex | null>(null);
  const [scanLoading, setScanLoading] = useState(true);
  const [scanError, setScanError] = useState<AgentSyncActionError | null>(null);
  const [scanErrorDetail, setScanErrorDetail] = useState<string | null>(null);
  const [scanTicket, setScanTicket] = useState(0);
  const [activity, setActivity] = useState<string | null>(null);
  const [syncTick, setSyncTick] = useState(0);
  const [refreshingAll, setRefreshingAll] = useState(false);
  const fullRefreshSeenBusy = useRef(false);
  const [tab, setTab] = useState(initialTab);
  const [installSelection, setInstallSelection] = useState<AssetSummary[]>([]);
  const [installSourceProjectId, setInstallSourceProjectId] = useState<string | null>(null);
  const [installTargetProjectId, setInstallTargetProjectId] = useState<string | null>(null);

  const scanRefresh = useCallback(() => setScanTicket((ticket) => ticket + 1), []);

  const openInstall = useCallback(
    (selection: AssetSummary[], preset?: InstallPreset) => {
      setInstallSelection(selection);
      setInstallSourceProjectId(preset?.sourceProjectId ?? null);
      setInstallTargetProjectId(preset?.targetProjectId ?? null);
      setTab("install");
      // The plan and the project list read the status; make it fresh.
      refreshStatus();
    },
    [refreshStatus]
  );

  useEffect(() => {
    let disposed = false;
    setScanLoading(true);
    setScanError(null);
    setScanErrorDetail(null);

    agentSyncScanIndex()
      .then((next) => {
        if (!disposed) setScanData(next);
      })
      .catch((cause: unknown) => {
        if (disposed) return;
        console.error("Failed to load the agent-sync scan index:", cause);
        setScanError(isAgentSyncError(cause) ? cause.code : "unknown");
        setScanErrorDetail(isAgentSyncError(cause) ? cause.message : null);
      })
      .finally(() => {
        if (!disposed) setScanLoading(false);
      });

    return () => {
      disposed = true;
    };
  }, [scanTicket]);

  useEffect(() => {
    const unlisteners = Promise.all([
      listen<AgentSyncStatusEvent>(AGENT_SYNC_STATUS_EVENT, ({ payload }) => {
        setActivity(payload.message ?? null);
      }),
      listen<AgentSyncPublishEvent>(AGENT_SYNC_PUBLISH_EVENT, ({ payload }) => {
        setActivity(
          payload.step === "published"
            ? t("agent-sync.events.published", { version: payload.version ?? "" })
            : null
        );
      }),
      listen<AgentSyncSyncEvent>(AGENT_SYNC_SYNC_EVENT, ({ payload }) => {
        const key = SYNC_STEP_KEYS[payload.step];
        setActivity(key ? t(key) : null);
        // A pull can fast-forward the project worktrees too, so the project
        // assets tab re-reads its store instead of showing a stale HEAD.
        setSyncTick((tick) => tick + 1);
        // A background pull can change what is installed; the installed and
        // check tabs read that from the status.
        if (payload.pulled || payload.materialized > 0) refreshStatus();
      }),
    ]);

    return () => {
      void unlisteners.then((offs) => offs.forEach((off) => off()));
    };
  }, [refreshStatus, t]);

  const refreshAll = useCallback(() => {
    if (refreshingAll) return;
    fullRefreshSeenBusy.current = false;
    setRefreshingAll(true);
    refreshStatus();
    refreshAssets();
    scanRefresh();
  }, [refreshAssets, refreshingAll, refreshStatus, scanRefresh]);

  // Keep the header busy until all three reads have started and settled.
  useEffect(() => {
    if (!refreshingAll) return;
    if (status.loading || assets.loading || scanLoading) {
      fullRefreshSeenBusy.current = true;
      return;
    }
    if (fullRefreshSeenBusy.current) {
      fullRefreshSeenBusy.current = false;
      setRefreshingAll(false);
    }
  }, [assets.loading, refreshingAll, scanLoading, status.loading]);

  const scan = useMemo<AgentSyncScanState>(
    () => ({
      data: scanData,
      loading: scanLoading,
      error: scanError,
      errorDetail: scanErrorDetail,
      refresh: scanRefresh,
      apply: setScanData,
    }),
    [scanData, scanError, scanErrorDetail, scanLoading, scanRefresh]
  );

  const value = useMemo<AgentSyncPageState>(
    () => ({
      status,
      assets,
      scan,
      activity,
      syncTick,
      refreshAll,
      refreshingAll,
      tab,
      setTab,
      builtinSource,
      installSelection,
      setInstallSelection,
      installSourceProjectId,
      installTargetProjectId,
      openInstall,
    }),
    [
      activity,
      assets,
      builtinSource,
      installSelection,
      installSourceProjectId,
      installTargetProjectId,
      openInstall,
      refreshAll,
      refreshingAll,
      scan,
      status,
      syncTick,
      tab,
    ]
  );

  return <AgentSyncPageContext.Provider value={value}>{children}</AgentSyncPageContext.Provider>;
}

export function useAgentSyncPage(): AgentSyncPageState {
  const context = useContext(AgentSyncPageContext);
  if (context === null) {
    throw new Error("useAgentSyncPage must be used inside AgentSyncPageProvider");
  }
  return context;
}
