// Adapted from moin (MIT), https://github.com/exxvius/moin at 79e7587.
// See `src-tauri/moin-core/UPSTREAM.md` for the porting record.

import { useId } from "react";
import { Pause, Play, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAppTranslation } from "@/hooks/use-app-translation";

/**
 * Bulk actions for the current selection.
 *
 * The cluster sits on the filter row all the time — a button that appears only
 * once something is ticked is easy to miss — and is gated on what the selection
 * can actually do: pause needs a pausable task, resume a paused one, delete only
 * rows that are no longer active. When every selected row is still active the
 * delete button stays disabled and says why.
 */
export interface TaskBulkActionsProps {
  selectedCount: number;
  visibleCount: number;
  pauseableCount: number;
  resumeableCount: number;
  deletableCount: number;
  busy?: boolean;
  onPause: () => void;
  onResume: () => void;
  onDelete: () => void;
}

export function TaskBulkActions({
  selectedCount,
  visibleCount,
  pauseableCount,
  resumeableCount,
  deletableCount,
  busy = false,
  onPause,
  onResume,
  onDelete,
}: TaskBulkActionsProps) {
  const { t } = useAppTranslation();
  const blockedId = useId();
  const hasSelection = selectedCount > 0;
  const blocked = hasSelection && deletableCount === 0;

  return (
    <div className="ml-auto flex min-w-0 flex-wrap items-center gap-1" aria-busy={busy}>
      {/* First child, so the buttons keep their place and the counter grows left. */}
      {hasSelection && (
        <span className="text-muted-foreground px-1 text-xs tabular-nums">
          {t("moin.common.selectedCount", { selected: selectedCount, total: visibleCount })}
        </span>
      )}
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={pauseableCount === 0 || busy}
        onClick={onPause}
      >
        <Pause />
        {t("moin.action.pause")}
      </Button>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={resumeableCount === 0 || busy}
        onClick={onResume}
      >
        <Play />
        {t("moin.action.resume")}
      </Button>
      {blocked && (
        <span id={blockedId} className="text-muted-foreground max-w-56 text-xs">
          {t("moin.action.bulkBlocked")}
        </span>
      )}
      <Button
        type="button"
        variant="destructive"
        size="sm"
        disabled={deletableCount === 0 || busy}
        aria-describedby={blocked ? blockedId : undefined}
        onClick={onDelete}
      >
        <Trash2 />
        {t("moin.action.delete")}
      </Button>
    </div>
  );
}
