import type { BackupHistoryEntry } from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatBytes, formatDateTime } from "../format";

type HistoryListProps = {
  entries: BackupHistoryEntry[];
  loading: boolean;
  disabled: boolean;
  onVerify: (entry: BackupHistoryEntry) => void;
  onRestore: (entry: BackupHistoryEntry) => void;
  onForget: (entry: BackupHistoryEntry) => void;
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
  disabled,
  onVerify,
  onRestore,
  onForget,
}: HistoryListProps) {
  const { t, language } = useAppTranslation();

  return (
    <section className="space-y-2">
      <h2 className="text-sm font-semibold">{t("backup.history.title")}</h2>

      {loading ? (
        <div className="space-y-2">
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </div>
      ) : entries.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t("backup.history.empty")}</p>
      ) : (
        <div className="divide-border divide-y rounded-md border">
          {entries.map((entry) => (
            <div key={entry.id} className="flex flex-wrap items-center gap-3 p-3">
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium" title={entry.path}>
                  {entry.path}
                </div>
                <div className="text-muted-foreground mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs">
                  <span>{formatDateTime(entry.createdAt, language)}</span>
                  <span>{t(`backup.tier.${entry.tier}`)}</span>
                  <span>{formatBytes(entry.bytes)}</span>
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
