import type { Progress } from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { Button } from "@/components/ui/button";
import { Progress as ProgressBar } from "@/components/ui/progress";
import { formatBytes } from "../format";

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

  let value: number | undefined;
  if (progress) {
    if (progress.bytesTotal > 0) value = (progress.bytesDone / progress.bytesTotal) * 100;
    else if (progress.total > 0) value = (progress.current / progress.total) * 100;
  }

  return (
    <div className="space-y-3 rounded-lg border p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="text-sm font-medium">{phase}</div>
        {itemTitle && <div className="text-muted-foreground truncate text-xs">{itemTitle}</div>}
      </div>
      <ProgressBar value={value ?? 0} />
      <div className="text-muted-foreground flex flex-wrap items-center justify-between gap-2 text-xs">
        <span>
          {progress && progress.bytesTotal > 0
            ? `${formatBytes(progress.bytesDone)} / ${formatBytes(progress.bytesTotal)}`
            : progress && progress.total > 0
              ? `${progress.current} / ${progress.total}`
              : t("backup.status.phase.plan")}
        </span>
        <Button type="button" variant="outline" size="sm" disabled={cancelling} onClick={onCancel}>
          {cancelling ? t("backup.create.cancelling") : t("backup.create.cancel")}
        </Button>
      </div>
    </div>
  );
}
