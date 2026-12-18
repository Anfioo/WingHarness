import type { MoinSegmentProgress, MoinTaskProgress, MoinTaskStatus } from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { formatBytes, formatPercent, percent } from "@/lib/moin/format";
import { cn } from "@/lib/utils";

/** Share of one connection's byte range that has arrived, clamped to 0–100. */
export function segmentShare(segment: MoinSegmentProgress): number {
  const length = Math.max(1, segment.end - segment.start + 1);
  const received = Math.min(length, Math.max(0, segment.position - segment.start));
  return (received / length) * 100;
}

/**
 * The progress bar drawn under a task row.
 *
 * A segmented transfer reports one byte range per connection, so the bar is one
 * track per connection: each track's width follows its share of the file and its
 * fill follows that connection's own position. Transfers that report no segments
 * (a single stream, or aria2) fall back to one aggregate bar.
 *
 * Known totals expose a determinate progressbar; unknown totals stay
 * indeterminate, show what has arrived, and only animate while the engine is
 * actually transferring.
 */
export function SegmentBar({
  progress,
  status,
  label,
}: {
  progress: MoinTaskProgress;
  status: MoinTaskStatus;
  label: string;
}) {
  const { t } = useAppTranslation();
  const segments = progress.segments;
  const completion = percent(progress.received, progress.total);
  const receivedLabel = formatBytes(progress.received);
  const progressLabel = t("moin.progress.labelNamed", { name: label });
  const unknownText =
    status === "moving"
      ? t("moin.progress.moving")
      : t("moin.progress.unknown", { received: receivedLabel });
  const indeterminate = completion === null && status === "downloading";

  if (segments.length <= 1) {
    if (completion === null) {
      return (
        <div className="flex min-w-0 flex-col gap-1">
          <div
            role="progressbar"
            aria-label={progressLabel}
            aria-valuetext={unknownText}
            className="bg-muted h-1.5 overflow-hidden rounded-full"
          >
            {indeterminate && (
              <div className="bg-primary h-full w-1/3 animate-pulse rounded-full motion-reduce:hidden [.reduce-motion_&]:hidden" />
            )}
          </div>
          <span className="text-muted-foreground text-[11px]">{unknownText}</span>
        </div>
      );
    }

    return (
      <div className="flex min-w-0 flex-col gap-1">
        <div
          role="progressbar"
          aria-label={progressLabel}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(completion)}
          aria-valuetext={formatPercent(completion)}
          className="bg-muted h-1.5 overflow-hidden rounded-full"
        >
          <div
            className={cn(
              "bg-primary h-full rounded-full",
              status === "downloading" && "transition-[width] duration-200"
            )}
            style={{ width: `${completion}%` }}
          />
        </div>
        {status === "moving" && (
          <span className="text-muted-foreground text-[11px]">{t("moin.progress.moving")}</span>
        )}
      </div>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex items-center gap-2">
        <div
          role="progressbar"
          aria-label={progressLabel}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={completion === null ? undefined : Math.round(completion)}
          aria-valuetext={
            completion === null
              ? unknownText
              : t("moin.task.progressValue", {
                  percent: formatPercent(completion),
                  count: segments.length,
                })
          }
          className="flex min-w-0 flex-1 gap-px"
        >
          {segments.map((segment, index) => {
            const length = Math.max(1, segment.end - segment.start + 1);
            const share = segmentShare(segment);
            return (
              <div
                key={`${segment.start}-${segment.end}`}
                title={t("moin.task.segmentTooltip", {
                  index: index + 1,
                  percent: formatPercent(share),
                })}
                className="bg-muted h-1.5 overflow-hidden rounded-full"
                style={{ flexBasis: 0, flexGrow: length }}
              >
                <div
                  className={cn(
                    "bg-primary h-full",
                    status === "downloading" && "transition-[width] duration-200"
                  )}
                  style={{ width: `${share}%` }}
                />
              </div>
            );
          })}
        </div>
        <span className="text-muted-foreground shrink-0 text-[11px] tabular-nums">
          {t("moin.task.connections", { count: segments.length })}
        </span>
      </div>
      {completion === null && (
        <span className="text-muted-foreground text-[11px]">{unknownText}</span>
      )}
    </div>
  );
}
