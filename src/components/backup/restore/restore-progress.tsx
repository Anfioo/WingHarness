import type { Progress } from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { BackupTaskProgress } from "../task-progress";

type RestoreProgressProps = {
  progress: Progress | null;
  cancelling: boolean;
  onCancel: () => void;
};

/**
 * The running apply: phase, the item being replaced and how much has been
 * written. Cancel asks the backend to stop at the next file boundary and to
 * roll back what it already replaced.
 */
export function RestoreProgress({ progress, cancelling, onCancel }: RestoreProgressProps) {
  const { t } = useAppTranslation();
  const phase = progress
    ? t(`backup.status.phase.${progress.phase}`, { defaultValue: progress.phase })
    : t("backup.apply.applying");
  const itemTitle = progress?.itemId
    ? t(`backup.item.${progress.itemId}.title`, { defaultValue: progress.itemId })
    : null;

  return (
    <BackupTaskProgress
      phase={phase}
      itemTitle={itemTitle}
      progress={progress}
      unknownText={t("backup.apply.applying")}
      showPercent
      cancelling={cancelling}
      onCancel={onCancel}
      cancelLabel={t("backup.common.cancelTask")}
      cancellingLabel={t("backup.apply.cancelling")}
    />
  );
}
