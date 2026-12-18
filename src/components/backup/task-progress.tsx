import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Progress as ProgressBar } from "@/components/ui/progress";
import type { Progress } from "@/commands";
import { formatBytes } from "./format";

type BackupTaskProgressProps = {
  phase: string;
  itemTitle: string | null;
  progress: Progress | null;
  /** Shown in place of a fake empty bar while no measurable total exists. */
  unknownText: string;
  showPercent?: boolean;
  cancelling: boolean;
  onCancel: () => void;
  cancelLabel: string;
  cancellingLabel: string;
};

/**
 * Shared progress card for the create, project and restore tasks. A real total
 * yields a determinate bar; an unknown total shows a spinner and the stage text
 * instead of an empty track pretending to be zero.
 */
export function BackupTaskProgress({
  phase,
  itemTitle,
  progress,
  unknownText,
  showPercent = false,
  cancelling,
  onCancel,
  cancelLabel,
  cancellingLabel,
}: BackupTaskProgressProps) {
  let value: number | undefined;
  let amount: string | null = null;
  if (progress) {
    if (progress.bytesTotal > 0) {
      value = (progress.bytesDone / progress.bytesTotal) * 100;
      amount = `${formatBytes(progress.bytesDone)} / ${formatBytes(progress.bytesTotal)}`;
    } else if (progress.total > 0) {
      value = (progress.current / progress.total) * 100;
      amount = `${progress.current} / ${progress.total}`;
    }
  }
  const known = value !== undefined;
  const meta =
    value !== undefined ? (showPercent ? `${Math.round(value)}% · ${amount}` : amount) : "";

  return (
    <div className="space-y-3 rounded-lg border p-4" aria-busy={known ? undefined : true}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div role="status" className="text-sm font-medium">
          {phase}
        </div>
        {itemTitle && (
          <div className="text-muted-foreground min-w-0 truncate text-xs" title={itemTitle}>
            {itemTitle}
          </div>
        )}
      </div>
      {known ? (
        <div className="flex min-h-5 items-center">
          <ProgressBar
            value={value}
            aria-label={phase}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={value}
            aria-valuetext={amount ?? undefined}
          />
        </div>
      ) : (
        <div className="text-muted-foreground flex min-h-5 items-center gap-2 text-xs">
          <Loader2
            className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
            aria-hidden
          />
          <span>{unknownText}</span>
        </div>
      )}
      <div className="text-muted-foreground flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="ml-auto min-w-0 text-right tabular-nums">{meta}</span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="shrink-0"
          disabled={cancelling}
          onClick={onCancel}
        >
          {cancelling ? cancellingLabel : cancelLabel}
        </Button>
      </div>
    </div>
  );
}
