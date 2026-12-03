import { FileText, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { BackupRestoreReport } from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { CopyButton } from "./copy-button";
import { ExternalChecklist } from "./external-checklist";
import { formatBytes } from "../format";

type RestoreReportProps = {
  report: BackupRestoreReport;
  onRestart: () => void;
};

/**
 * The success screen: what was replaced, where the old data went and the manual
 * steps that remain. Restarting is the only way back to a usable app, so it is
 * the one prominent button.
 */
export function RestoreReport({ report, onRestart }: RestoreReportProps) {
  const { t } = useAppTranslation();

  return (
    <div className="space-y-4">
      <section className="space-y-2">
        <h2 className="text-sm font-semibold">{t("backup.report.applied")}</h2>
        {report.applied.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t("backup.plan.empty")}</p>
        ) : (
          <ul className="divide-border divide-y rounded-lg border">
            {report.applied.map((item) => (
              <li key={item.id} className="space-y-1 px-4 py-2.5">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-sm font-medium">
                    {t(`backup.item.${item.id}.title`, { defaultValue: item.id })}
                  </span>
                  <span className="text-muted-foreground text-xs">
                    {`${item.files} ${t("backup.plan.files")} · ${formatBytes(item.bytes)}`}
                  </span>
                </div>
                {item.target && (
                  <div className="flex min-w-0 items-center gap-1">
                    <span
                      className="text-muted-foreground min-w-0 flex-1 truncate font-mono text-xs"
                      title={item.target}
                    >
                      {item.target}
                    </span>
                    <CopyButton value={item.target} />
                  </div>
                )}
                {item.backup && (
                  <div className="flex min-w-0 items-center gap-1">
                    <span className="text-muted-foreground shrink-0 text-xs">
                      {t("backup.report.backups")}
                    </span>
                    <span
                      className="text-muted-foreground min-w-0 flex-1 truncate font-mono text-xs"
                      title={item.backup}
                    >
                      {item.backup}
                    </span>
                    <CopyButton value={item.backup} />
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {report.skipped.length > 0 && (
        <section className="space-y-1">
          <h2 className="text-sm font-semibold">{t("backup.report.skipped")}</h2>
          <ul className="text-muted-foreground space-y-0.5 text-sm">
            {report.skipped.map((id) => (
              <li key={id}>{t(`backup.item.${id}.title`, { defaultValue: id })}</li>
            ))}
          </ul>
        </section>
      )}

      {report.backups.length > 0 && (
        <section className="space-y-1">
          <h2 className="text-sm font-semibold">{t("backup.report.backups")}</h2>
          <ul className="space-y-1">
            {report.backups.map((path) => (
              <li key={path} className="flex min-w-0 items-center gap-1">
                <span
                  className="text-muted-foreground min-w-0 flex-1 truncate font-mono text-xs"
                  title={path}
                >
                  {path}
                </span>
                <CopyButton value={path} />
              </li>
            ))}
          </ul>
        </section>
      )}

      {report.notes.length > 0 && (
        <section className="space-y-1">
          <h2 className="text-sm font-semibold">{t("backup.preflight.warning")}</h2>
          <ul className="text-muted-foreground space-y-0.5 text-sm">
            {report.notes.map((note, index) => (
              <li key={`${note}-${index}`}>{note}</li>
            ))}
          </ul>
        </section>
      )}

      <section className="space-y-2">
        <h2 className="text-sm font-semibold">{t("backup.report.external")}</h2>
        <p className="text-muted-foreground text-xs">
          {t("backup.external.system.machineState.detail")}
        </p>
        <ExternalChecklist actions={report.external} />
      </section>

      <div className="flex flex-wrap items-center gap-2 border-t pt-4">
        <Button type="button" size="lg" onClick={onRestart}>
          <RotateCw />
          {t("backup.report.restart")}
        </Button>
        <span className="text-muted-foreground flex min-w-0 items-center gap-1 text-xs">
          <FileText className="size-3.5 shrink-0" aria-hidden />
          <span className="truncate font-mono" title={report.reportPath}>
            {report.reportPath}
          </span>
          <CopyButton value={report.reportPath} />
        </span>
      </div>
    </div>
  );
}
