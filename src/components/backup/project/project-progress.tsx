import type { Progress } from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { BackupTaskProgress } from "../task-progress";

type ProjectProgressProps = {
  progress: Progress | null;
  cancelling: boolean;
  onCancel: () => void;
};

/**
 * The running project backup: phase, the item being collected and how much has
 * been written. Cancelling stays available while the engine stops at its next
 * boundary.
 */
export function ProjectProgress({ progress, cancelling, onCancel }: ProjectProgressProps) {
  const { t } = useAppTranslation();
  const phase = progress
    ? t(`backup.status.phase.${progress.phase}`, { defaultValue: progress.phase })
    : t("backup.create.progress");
  const itemTitle = progress?.itemId
    ? t(`backup.item.${progress.itemId}.title`, { defaultValue: progress.itemId })
    : null;

  return (
    <BackupTaskProgress
      phase={phase}
      itemTitle={itemTitle}
      progress={progress}
      unknownText={t("backup.status.phase.plan")}
      cancelling={cancelling}
      onCancel={onCancel}
      cancelLabel={t("backup.create.cancel")}
      cancellingLabel={t("backup.create.cancelling")}
    />
  );
}
