// The assets tab: the repository strip, the asset workspace and the compact
// schedule bar. Scanning and importing live in the decision tab; publishing,
// installing and uninstalling start from the workspace inspector.

import { useMemo, useState } from "react";
import { toast } from "sonner";
import { agentSyncAbort, agentSyncErrorKey, isAgentSyncError, type AssetSummary } from "@/commands";
import { AssetWorkspace } from "@/components/agent-sync/asset-workspace";
import { PublishDialog } from "@/components/agent-sync/publish-dialog";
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
  const { status, refreshAll } = useAgentSyncPage();

  const [publishTarget, setPublishTarget] = useState<AssetSummary | null>(null);
  const [publishOpen, setPublishOpen] = useState(false);
  const [abortTarget, setAbortTarget] = useState<AssetSummary | null>(null);
  const [aborting, setAborting] = useState(false);

  const repo = status.data?.repo ?? null;
  const initialized = useMemo(
    () => status.error === null && repo !== null && repo.initialized,
    [repo, status.error]
  );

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
          <AssetWorkspace onPublish={openPublish} onAbort={setAbortTarget} />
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
