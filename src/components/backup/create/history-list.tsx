import type { BackupHistoryEntry } from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ErrorNote } from "../error-note";
import { fileName, formatBytes, formatDateTime } from "../format";

type HistoryListProps = {
  entries: BackupHistoryEntry[];
  loading: boolean;
  error: boolean;
  disabled: boolean;
  onVerify: (entry: BackupHistoryEntry) => void;
  onRestore: (entry: BackupHistoryEntry) => void;
  onForget: (entry: BackupHistoryEntry) => void;
  onRetry: () => void;
};

/** The archive's own word for a finished create maps to the same badge. */
function statusKey(status: string): string {
  if (status === "ok" || status === "completed") return "backup.status.done";
  if (status === "failed") return "backup.status.failed";
  if (status === "cancelled") return "backup.status.cancelled";
  return status;
}

/** Finished archives, newest first, each with its three row actions. */
export function HistoryList({
  entries,
  loading,
  error,
  disabled,
  onVerify,
  onRestore,
  onForget,
  onRetry,
}: HistoryListProps) {
  const { t, language } = useAppTranslation();

  return (
    <section className="space-y-2">
      <h2 id="backup-history-title" className="text-sm font-semibold">
        {t("backup.history.title")}
      </h2>

      {error && (
        <div className="flex flex-wrap items-center gap-2">
          <ErrorNote alert className="min-w-0 flex-1">
            {t("backup.history.loadFailed")}
          </ErrorNote>
          <Button type="button" variant="outline" size="sm" disabled={loading} onClick={onRetry}>
            {t("backup.history.retry")}
          </Button>
        </div>
      )}

      {loading ? (
        <div className="space-y-2">
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </div>
      ) : entries.length === 0 ? (
        error ? null : (
          <p className="text-muted-foreground text-sm">{t("backup.history.empty")}</p>
        )
      ) : (
        <div className="divide-border divide-y rounded-md border">
          {entries.map((entry) => (
            <div key={entry.id} className="flex flex-wrap items-center gap-3 p-3">
              <div className="min-w-0 flex-1 basis-56">
                <details className="group min-w-0">
                  <summary className="focus-visible:outline-foreground cursor-pointer text-sm font-medium [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-offset-2">
                    {fileName(entry.path)}
                  </summary>
                  <p className="text-muted-foreground mt-1 font-mono text-xs [overflow-wrap:anywhere] whitespace-pre-wrap select-text">
                    {entry.path}
                  </p>
                </details>
                <div className="text-muted-foreground mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs">
                  <span>{formatDateTime(entry.createdAt, language)}</span>
                  <span>{t(`backup.tier.${entry.tier}`)}</span>
                  <span className="tabular-nums">{formatBytes(entry.bytes)}</span>
                  <Badge variant="outline">{t(statusKey(entry.status))}</Badge>
                </div>
              </div>
              <div className="flex shrink-0 gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={disabled}
                  onClick={() => onVerify(entry)}
                >
                  {t("backup.history.verify")}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={disabled}
                  onClick={() => onRestore(entry)}
                >
                  {t("backup.history.restore")}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={disabled}
                  onClick={() => onForget(entry)}
                >
                  {t("backup.history.forget")}
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
