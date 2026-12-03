// The most recent startup run: its trigger, its times, and one row per module
// with the English detail the backend recorded.

import { LoaderCircle, Play, RefreshCw } from "lucide-react";
import type { AutostartModule, AutostartRunRecord, AutostartStatus } from "@/commands";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { AutostartGroup, AutostartStatusBadge } from "./autostart-layout";

const MODULE_ORDER: AutostartModule[] = ["clash", "frp", "mail", "plugins", "codeg"];

type AutostartLastRunProps = {
  lastRun: AutostartRunRecord | null;
  status: AutostartStatus;
  testing: boolean;
  saving: boolean;
  onRunNow: () => void;
  onRefresh: () => void;
};

/** The backend writes ISO 8601 timestamps; an empty or odd value is shown as-is. */
function formatTime(value: string, language: string): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString(language);
}

/**
 * A module without a recorded entry did not take part, so it reads as skipped.
 * The test button is disabled while a run is queued or in flight; refresh
 * re-reads the registration and availability as well as the last run.
 */
export function AutostartLastRun({
  lastRun,
  status,
  testing,
  saving,
  onRunNow,
  onRefresh,
}: AutostartLastRunProps) {
  const { t, language } = useAppTranslation();
  const busy = testing || status.running;

  return (
    <AutostartGroup
      title={t("autostart.lastRun.title")}
      description={t("autostart.lastRun.description")}
    >
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" disabled={busy || saving} onClick={onRunNow}>
          {busy ? <LoaderCircle className="animate-spin" /> : <Play />}
          {t(status.running ? "autostart.lastRun.running" : "autostart.lastRun.runNow")}
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={onRefresh}>
          <RefreshCw />
          {t("autostart.lastRun.refresh")}
        </Button>
      </div>

      {!lastRun ? (
        <p className="text-muted-foreground text-sm">{t("autostart.lastRun.never")}</p>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
            <Badge variant="secondary">
              {t(
                lastRun.trigger === "manual"
                  ? "autostart.lastRun.triggerManual"
                  : "autostart.lastRun.triggerStartup"
              )}
            </Badge>
            <span className="text-muted-foreground">
              {t("autostart.lastRun.startedAt")}: {formatTime(lastRun.startedAt, language)}
            </span>
            <span className="text-muted-foreground">
              {t("autostart.lastRun.finishedAt")}: {formatTime(lastRun.finishedAt, language)}
            </span>
          </div>

          <ul className="divide-border divide-y rounded-md border">
            {MODULE_ORDER.map((module) => {
              const entry = lastRun.entries.find((item) => item.module === module);
              return (
                <li key={module} className="flex items-start justify-between gap-3 px-3 py-2">
                  <div className="min-w-0">
                    <p className="text-sm">{t(`autostart.lastRun.module.${module}`)}</p>
                    {entry?.detail && (
                      <p className="text-muted-foreground mt-0.5 font-mono text-xs break-words whitespace-pre-wrap">
                        {entry.detail}
                      </p>
                    )}
                  </div>
                  <AutostartStatusBadge status={entry?.status ?? "skipped"} />
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </AutostartGroup>
  );
}
