import { Lock } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { BackupPreflightItem, BackupPreflightReport, RestoreAction } from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { formatBytes, formatDateTime } from "../format";
import { ErrorNote } from "../error-note";

type RestorePreflightListProps = {
  preflight: BackupPreflightReport;
  selectedIds: string[];
  onToggle: (id: string) => void;
  onConfirm: () => void;
  busy: boolean;
};

/**
 * The dry run. Required items are locked on and cannot be skipped; selectable
 * items start from the backend's `selectedByDefault`. The list distinguishes a
 * fresh target (create) from an existing one (replace) by whether the preflight
 * reported conflicts at the target path.
 */
export function RestorePreflightList({
  preflight,
  selectedIds,
  onToggle,
  onConfirm,
  busy,
}: RestorePreflightListProps) {
  const { t, language } = useAppTranslation();

  const actionLabel = (item: BackupPreflightItem) => {
    if (item.action === "skip") return t("backup.preflight.skip");
    if (item.action === "copy") {
      return item.conflicts.length > 0
        ? t("backup.preflight.replace")
        : t("backup.preflight.create");
    }
    return t("backup.preflight.replace");
  };

  const actionVariant = (action: RestoreAction) => {
    if (action === "skip") return "outline" as const;
    return "secondary" as const;
  };

  const selectable = (item: BackupPreflightItem) => item.action !== "skip" && !item.required;
  const lacksSpace = preflight.freeBytes < preflight.requiredBytes;
  const nothingSelected = selectedIds.length === 0;

  return (
    <div className="space-y-4">
      <section className="rounded-lg border p-4">
        <h2 className="text-sm font-semibold">{t("backup.preflight.title")}</h2>
        <dl className="mt-2 grid gap-1 text-sm sm:grid-cols-2">
          <div className="flex justify-between gap-4">
            <dt className="text-muted-foreground">{t("backup.verify.version")}</dt>
            <dd>{preflight.app.version}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-muted-foreground">{t("backup.verify.identifier")}</dt>
            <dd className="truncate font-mono text-xs" title={preflight.app.identifier}>
              {preflight.app.identifier}
            </dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-muted-foreground">{t("backup.verify.created")}</dt>
            <dd>{formatDateTime(preflight.createdAt, language)}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-muted-foreground">{t("backup.history.tier")}</dt>
            <dd>{t(`backup.tier.${preflight.tier}`)}</dd>
          </div>
        </dl>
      </section>

      <section className="rounded-lg border">
        {preflight.items.length === 0 ? (
          <p className="text-muted-foreground p-4 text-sm">{t("backup.plan.empty")}</p>
        ) : (
          <ul className="divide-border divide-y">
            {preflight.items.map((item) => {
              const title = t(`backup.item.${item.id}.title`, { defaultValue: item.id });
              const checked = item.required || selectedIds.includes(item.id);
              const checkboxId = `backup-preflight-${item.id}`;
              const previewConflicts = item.conflicts.slice(0, 3);
              const extraConflicts = item.conflicts.slice(3);
              return (
                <li key={item.id} className="px-4 py-2.5">
                  <div className="flex items-start gap-3">
                    {item.required ? (
                      <span className="mt-0.5 flex shrink-0 items-center gap-1">
                        <Lock className="text-muted-foreground size-3.5" aria-hidden />
                        <span className="text-muted-foreground text-xs">
                          {t("backup.preflight.required")}
                        </span>
                      </span>
                    ) : (
                      <input
                        id={checkboxId}
                        type="checkbox"
                        className="accent-primary mt-0.5 size-4 shrink-0"
                        checked={checked}
                        disabled={!selectable(item) || busy}
                        onChange={() => onToggle(item.id)}
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex min-h-7 flex-wrap items-center gap-2">
                        {item.required ? (
                          <span className="text-sm font-medium break-words">{title}</span>
                        ) : (
                          <label htmlFor={checkboxId} className="text-sm font-medium break-words">
                            {title}
                          </label>
                        )}
                        <Badge variant={actionVariant(item.action)}>{actionLabel(item)}</Badge>
                        <span className="text-muted-foreground ml-auto text-xs tabular-nums">
                          {formatBytes(item.size)}
                        </span>
                      </div>
                      {item.conflicts.length > 0 && (
                        <div className="mt-1">
                          <span className="text-muted-foreground text-xs">
                            {t("backup.preflight.conflictCount", {
                              count: item.conflicts.length,
                            })}
                          </span>
                          <ul className="mt-0.5 space-y-0.5">
                            {previewConflicts.map((path, index) => (
                              <li
                                key={`${path}-${index}`}
                                className="text-muted-foreground font-mono text-xs [overflow-wrap:anywhere]"
                              >
                                {path}
                              </li>
                            ))}
                          </ul>
                          {extraConflicts.length > 0 && (
                            <details className="mt-1">
                              <summary className="text-muted-foreground hover:text-foreground focus-visible:outline-foreground cursor-pointer text-xs focus-visible:outline-2 focus-visible:outline-offset-2">
                                {t("backup.preflight.moreConflicts", {
                                  count: extraConflicts.length,
                                })}
                              </summary>
                              <ul className="mt-1 space-y-0.5">
                                {extraConflicts.map((path, index) => (
                                  <li
                                    key={`${path}-${index}`}
                                    className="text-muted-foreground font-mono text-xs [overflow-wrap:anywhere]"
                                  >
                                    {path}
                                  </li>
                                ))}
                              </ul>
                            </details>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="space-y-1 rounded-lg border p-4 text-sm">
        <div className="flex justify-between gap-4">
          <span className="text-muted-foreground">{t("backup.preflight.spaceRequired")}</span>
          <span className="tabular-nums">{formatBytes(preflight.requiredBytes)}</span>
        </div>
        <div className="flex justify-between gap-4">
          <span className="text-muted-foreground">{t("backup.preflight.spaceFree")}</span>
          <span className="tabular-nums">{formatBytes(preflight.freeBytes)}</span>
        </div>
        {lacksSpace && <ErrorNote>{t("backup.preflight.noSpace")}</ErrorNote>}
      </section>

      {preflight.warnings.length > 0 && (
        <section className="space-y-1 rounded-lg border p-4">
          <h3 className="text-sm font-semibold">{t("backup.preflight.warning")}</h3>
          <ul className="space-y-1 text-sm">
            {preflight.warnings.map((warning, index) => (
              <li key={`${warning.code}-${index}`} className="text-muted-foreground">
                {t(`backup.warning.${warning.code}`, {
                  defaultValue: warning.detail ?? warning.code,
                })}
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="space-y-2">
        <p className="text-muted-foreground text-sm">{t("backup.apply.replaceNote")}</p>
        {nothingSelected && (
          <p className="text-muted-foreground text-xs">{t("backup.preflight.nothingSelected")}</p>
        )}
        <Button type="button" disabled={busy || lacksSpace || nothingSelected} onClick={onConfirm}>
          {t("backup.common.confirm")}
        </Button>
      </div>
    </div>
  );
}
