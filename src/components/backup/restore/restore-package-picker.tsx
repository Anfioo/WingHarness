import { FileArchive, FolderOpen, Loader2, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { HeaderInfo } from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { fileName, formatBytes } from "../format";

type RestorePackagePickerProps = {
  packagePath: string | null;
  header: HeaderInfo | null;
  busy: boolean;
  /** The archive written by `backup_schedule_restore`, when one is waiting. */
  pendingPath: string | null;
  onPick: () => void;
  onSchedule: () => void;
  onCancelScheduled: () => void;
  onRestart: () => void;
};

/**
 * Normal mode's Restore tab: pick a `.whz`, inspect its header without the
 * password, then schedule the restore that runs before the modules start.
 *
 * A scheduled archive means the app was not restarted yet; the only useful
 * actions are restarting now or dropping the schedule.
 */
export function RestorePackagePicker({
  packagePath,
  header,
  busy,
  pendingPath,
  onPick,
  onSchedule,
  onCancelScheduled,
  onRestart,
}: RestorePackagePickerProps) {
  const { t } = useAppTranslation();

  if (pendingPath) {
    return (
      <section className="space-y-3 rounded-lg border p-4">
        <div className="flex items-center gap-2">
          <FileArchive className="text-muted-foreground size-4" />
          <h2 className="text-sm font-semibold">{t("backup.restore.scheduled")}</h2>
        </div>
        <p
          className="text-muted-foreground font-mono text-xs break-all"
          title={packagePath ?? pendingPath}
        >
          {packagePath ?? pendingPath}
        </p>
        <p className="text-sm">{t("backup.restore.restartRequired")}</p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" disabled={busy} onClick={onRestart}>
            <RotateCw />
            {t("backup.common.restartNow")}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={onCancelScheduled}
          >
            {t("backup.restore.cancelRestore")}
          </Button>
        </div>
      </section>
    );
  }

  return (
    <section className="space-y-4">
      <div className="space-y-1">
        <h2 className="text-base font-semibold">{t("backup.restore.title")}</h2>
        <p className="text-muted-foreground text-sm">{t("backup.restore.scheduled")}</p>
      </div>

      <Button type="button" variant="outline" disabled={busy} onClick={onPick}>
        {busy ? <Loader2 className="animate-spin" /> : <FolderOpen />}
        {t("backup.restore.pickPackage")}
      </Button>

      {packagePath && (
        <div className="space-y-3 rounded-lg border p-4">
          <div className="flex min-w-0 items-center gap-2">
            <FileArchive className="text-muted-foreground size-4 shrink-0" />
            <div className="min-w-0">
              <div className="truncate text-sm font-medium">{fileName(packagePath)}</div>
              <div className="text-muted-foreground truncate font-mono text-xs" title={packagePath}>
                {packagePath}
              </div>
            </div>
          </div>

          <div>
            <div className="text-muted-foreground text-xs font-medium">
              {t("backup.verify.summary")}
            </div>
            {header ? (
              <dl className="mt-1 grid gap-1 text-sm">
                <div className="flex justify-between gap-4">
                  <dt className="text-muted-foreground">{t("backup.verify.bytes")}</dt>
                  <dd>{formatBytes(header.archiveSize)}</dd>
                </div>
                <div className="text-muted-foreground font-mono text-xs">
                  {`v${header.formatVersion} · Argon2id · m=${header.mCostKib} KiB · t=${header.tCost} · p=${header.pCost}`}
                </div>
              </dl>
            ) : (
              <div className="text-muted-foreground mt-1 flex items-center gap-2 text-sm">
                <Loader2 className="size-4 animate-spin" />
                {t("backup.loading")}
              </div>
            )}
          </div>

          <p className="text-muted-foreground text-xs">{t("backup.verify.headerOnly")}</p>

          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={busy || !header} onClick={onSchedule}>
              {t("backup.restore.schedule")}
            </Button>
            <Button type="button" variant="outline" disabled={busy} onClick={onPick}>
              {t("backup.common.browse")}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
