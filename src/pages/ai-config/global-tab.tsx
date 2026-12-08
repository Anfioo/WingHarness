// The assets tab: the repository strip, the asset workspace and the compact
// schedule bar. Scanning and importing live in the decision tab; publishing,
// installing and uninstalling start from the workspace inspector.

import { useMemo, useState } from "react";
import { toast } from "sonner";
import {
  agentSyncAbort,
  agentSyncAssetDetail,
  agentSyncCheck,
  agentSyncErrorKey,
  agentSyncPublish,
  agentSyncPush,
  agentSyncSupportedAgentsSet,
  isAgentSyncError,
  type AssetSummary,
} from "@/commands";
import { AssetWorkspace, type AssetWorkspaceSource } from "@/components/agent-sync/asset-workspace";
import { PublishDialog, type PublishBackend } from "@/components/agent-sync/publish-dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useAgentSyncPage } from "./context";
import { RepoStrip } from "./repo-strip";
import { SchedulePanel } from "./schedule-panel";

export function GlobalTab() {
  const { t } = useAppTranslation();
  const { status, assets, openInstall, refreshAll } = useAgentSyncPage();

  const [publishTarget, setPublishTarget] = useState<AssetSummary | null>(null);
  const [publishOpen, setPublishOpen] = useState(false);
  const [abortTarget, setAbortTarget] = useState<AssetSummary | null>(null);
  const [aborting, setAborting] = useState(false);

  const repo = status.data?.repo ?? null;
  const initialized = useMemo(
    () => status.error === null && repo !== null && repo.initialized,
    [repo, status.error]
  );

  const statusData = status.data;
  const source = useMemo<AssetWorkspaceSource>(
    () => ({
      storePath: statusData?.repo.path ?? "",
      assets,
      loadDetail: agentSyncAssetDetail,
      saveSupportedAgents: agentSyncSupportedAgentsSet,
      installedEntries: (kind, id) =>
        (statusData?.global.installMap ?? []).filter(
          (entry) =>
            entry.assetType === kind && entry.assetId === id && entry.sourceScope === "global"
        ),
      installedStates: (kind, id) =>
        (statusData?.installStates ?? []).filter(
          (state) => state.assetType === kind && state.assetId === id
        ),
      isInstalled: (kind, id) =>
        (statusData?.installStates ?? []).some(
          (state) => state.assetType === kind && state.assetId === id
        ),
      uninstallSource: { scope: "global", projectId: null },
      onInstall: openInstall,
      canUninstall: true,
      installTargets: statusData?.global.installTargets ?? [],
      onChanged: status.refresh,
      openInstallTab: () => openInstall([]),
    }),
    [assets, openInstall, status.refresh, statusData]
  );

  const backend = useMemo<PublishBackend>(
    () => ({ check: agentSyncCheck, publish: agentSyncPublish, push: agentSyncPush }),
    []
  );

  const projectName = (id: string) =>
    statusData?.global.projects.find((project) => project.id === id)?.name || id;

  const openPublish = (asset: AssetSummary) => {
    setPublishTarget(asset);
    setPublishOpen(true);
  };

  const handleAbort = async () => {
    const target = abortTarget;
    if (target === null) return;

    setAborting(true);

    try {
      await agentSyncAbort(target.kind, target.id);
      toast.success(t("agent-sync.assets.aborted"));
      setAbortTarget(null);
      refreshAll();
    } catch (cause: unknown) {
      console.error("Agent-sync abort failed:", cause);
      toast.error(t(agentSyncErrorKey(isAgentSyncError(cause) ? cause.code : "unknown")));
    } finally {
      setAborting(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <RepoStrip />

      {initialized && (
        <>
          <AssetWorkspace
            source={source}
            projectName={projectName}
            onPublish={openPublish}
            onAbort={setAbortTarget}
          />
          <SchedulePanel />
        </>
      )}

      <PublishDialog
        asset={publishTarget}
        open={publishOpen}
        onOpenChange={(open) => {
          setPublishOpen(open);
          if (!open) setPublishTarget(null);
        }}
        backend={backend}
        onChanged={refreshAll}
      />

      <AlertDialog
        open={abortTarget !== null}
        onOpenChange={(open) => {
          if (!open && !aborting) setAbortTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("agent-sync.assets.abortConfirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("agent-sync.assets.abortConfirmDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={aborting}>
              {t("agent-sync.common.cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={aborting}
              onClick={(event) => {
                event.preventDefault();
                void handleAbort();
              }}
            >
              {aborting ? t("agent-sync.assets.aborting") : t("agent-sync.assets.abortConfirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
