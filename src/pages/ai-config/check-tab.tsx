// The check report tab: the last report the backend kept in the status DTO.
// Running a check lives in the publish dialog; this tab only renders the most
// recent result and its empty/error states.

import { AlertTriangle, RefreshCw, ShieldCheck } from "lucide-react";
import { agentSyncErrorKey } from "@/commands";
import { CheckReport } from "@/components/agent-sync/check-report";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useAgentSyncPage } from "./context";

export function CheckTab() {
  const { t } = useAppTranslation();
  const { status } = useAgentSyncPage();
  const report = status.data?.lastCheck ?? null;

  return (
    <div className="space-y-3">
      <section className="bg-card shadow-soft flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-3">
        <div className="min-w-0 space-y-0.5">
          <h2 className="text-sm font-semibold">{t("agent-sync.check.title")}</h2>
          <p className="text-muted-foreground text-xs">{t("agent-sync.check.description")}</p>
        </div>
        <Button variant="outline" size="sm" onClick={status.refresh} disabled={status.loading}>
          <RefreshCw className={status.loading ? "animate-spin" : undefined} />
          {status.loading ? t("agent-sync.check.reloading") : t("agent-sync.check.reload")}
        </Button>
      </section>

      {status.error !== null && (
        <div className="border-destructive/40 bg-destructive/5 flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-sm">
          <AlertTriangle className="size-4 shrink-0 text-red-600 dark:text-red-400" />
          <span className="text-foreground min-w-0 flex-1 break-words">
            {t(agentSyncErrorKey(status.error))}
          </span>
          <Button variant="outline" size="sm" onClick={status.refresh} disabled={status.loading}>
            {t("agent-sync.common.retry")}
          </Button>
        </div>
      )}

      {status.loading && report === null && (
        <section className="bg-card shadow-soft space-y-3 rounded-lg border p-4">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {[0, 1, 2, 3].map((tile) => (
              <Skeleton key={tile} className="h-16" />
            ))}
          </div>
          <Skeleton className="h-3 w-40" />
          <Skeleton className="h-3 w-full" />
        </section>
      )}

      {report === null && !status.loading && status.error === null && (
        <section className="border-border bg-card shadow-soft flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed px-6 py-12 text-center">
          <span className="bg-muted text-muted-foreground flex size-11 items-center justify-center rounded-full">
            <ShieldCheck className="size-5" />
          </span>
          <p className="text-muted-foreground text-sm">{t("agent-sync.check.empty")}</p>
        </section>
      )}

      {report !== null && (
        <section className="bg-card shadow-soft rounded-lg border p-4">
          <CheckReport report={report} />
        </section>
      )}
    </div>
  );
}
