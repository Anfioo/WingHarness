import { useState } from "react";
import { AlertTriangle, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAppTranslation } from "@/hooks/use-app-translation";

export type DeleteOutcomeFailure = {
  path: string;
  /** Native failure reason code from the permanent-delete result. */
  reason: string | null;
};

type DeleteOutcomeBannerProps = {
  removedCount: number;
  absentCount: number;
  failed: DeleteOutcomeFailure[];
  /** Formatted released bytes; omitted when nothing was released. */
  releasedBytes?: string;
  /** True when the delete succeeded but the follow-up list refresh failed. */
  refreshFailed?: boolean;
  onRescan: () => void;
  onDismiss: () => void;
};

const REASON_KEYS: Readonly<Record<string, string>> = {
  accessDenied: "systools.common.deleteOutcome.reasons.accessDenied",
  resourceBusy: "systools.common.deleteOutcome.reasons.resourceBusy",
  itemChanged: "systools.common.deleteOutcome.reasons.itemChanged",
  protected: "systools.common.deleteOutcome.reasons.protected",
  notFound: "systools.common.deleteOutcome.reasons.notFound",
  other: "systools.common.deleteOutcome.reasons.other",
};

function reasonKey(reason: string | null): string {
  if (reason && REASON_KEYS[reason]) return REASON_KEYS[reason];
  return "systools.common.deleteOutcome.reasons.other";
}

/** Persistent delete receipt shown above the list until dismissed or rescanned. */
export function DeleteOutcomeBanner({
  removedCount,
  absentCount,
  failed,
  releasedBytes,
  refreshFailed = false,
  onRescan,
  onDismiss,
}: DeleteOutcomeBannerProps) {
  const { t } = useAppTranslation();
  const [expanded, setExpanded] = useState(false);
  const hasFailures = failed.length > 0;

  return (
    <div
      role={hasFailures || refreshFailed ? "alert" : "status"}
      className="border-border bg-muted/40 mx-3 mt-2 rounded-md border px-3 py-2 text-xs"
    >
      <div className="flex flex-wrap items-start gap-2">
        <AlertTriangle className="text-foreground mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
        <div className="min-w-0 flex-1 space-y-1">
          <p className="text-foreground">
            {t("systools.common.deleteOutcome.summary", {
              removed: removedCount,
              absent: absentCount,
              failed: failed.length,
            })}
            {removedCount > 0 && releasedBytes
              ? ` ${t("systools.common.deleteOutcome.released", { bytes: releasedBytes })}`
              : ""}
          </p>
          {refreshFailed ? (
            <p className="text-muted-foreground">
              {t("systools.common.deleteOutcome.refreshFailed")}
            </p>
          ) : null}
          {hasFailures ? (
            <>
              <Button
                variant="link"
                size="xs"
                className="h-auto p-0 text-[11px]"
                aria-expanded={expanded}
                onClick={() => setExpanded((value) => !value)}
              >
                {expanded
                  ? t("systools.common.deleteOutcome.hideFailed")
                  : t("systools.common.deleteOutcome.showFailed", { count: failed.length })}
              </Button>
              {expanded ? (
                <ul className="space-y-1 border-t pt-1">
                  {failed.map((failure) => (
                    <li key={failure.path} className="flex flex-wrap items-start gap-x-2 gap-y-0.5">
                      <span className="text-foreground min-w-0 flex-1 basis-48 break-all select-text">
                        {failure.path}
                      </span>
                      <span className="text-muted-foreground shrink-0">
                        {t(reasonKey(failure.reason))}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button variant="outline" size="xs" onClick={onRescan}>
            {t("systools.common.deleteOutcome.rescan")}
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={t("systools.common.deleteOutcome.dismiss")}
            title={t("systools.common.deleteOutcome.dismiss")}
            onClick={onDismiss}
          >
            <X className="size-3.5" />
          </Button>
        </div>
      </div>
    </div>
  );
}
