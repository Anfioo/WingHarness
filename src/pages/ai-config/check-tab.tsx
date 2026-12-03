// The check report tab: the last report the backend kept in the status DTO.
// Running a check lives in the publish dialog; this tab only renders the most
// recent result and its empty/error states.

import { AlertTriangle, RefreshCw } from "lucide-react";
import { agentSyncErrorKey } from "@/commands";
import { CheckReport } from "@/components/agent-sync/check-report";
import { Button } from "@/components/ui/button";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useAgentSyncStatus } from "@/hooks/use-agent-sync-status";

export function CheckTab() {
  const { t } = useAppTranslation();
  const status = useAgentSyncStatus();
  const report = status.data?.lastCheck ?? null;

  return (
    <section className="border-border bg-card shadow-soft space-y-4 rounded-lg border p-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-medium">{t("agent-sync.check.title")}</h2>
        <Button variant="outline" size="sm" onClick={status.refresh} disabled={status.loading}>
          <RefreshCw className={status.loading ? "animate-spin" : undefined} />
          {status.loading ? t("agent-sync.refreshing") : t("agent-sync.refresh")}
        </Button>
      </header>

      {status.error !== null && (
        <div className="border-destructive/40 bg-destructive/5 text-destructive flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-sm">
          <AlertTriangle className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 break-words">{t(agentSyncErrorKey(status.error))}</span>
          <Button variant="outline" size="sm" onClick={status.refresh} disabled={status.loading}>
            {t("agent-sync.common.retry")}
          </Button>
        </div>
      )}

      {status.loading && report === null && (
        <p className="text-muted-foreground text-sm">{t("agent-sync.loading")}</p>
      )}

      {report === null && !status.loading && status.error === null && (
        <p className="text-muted-foreground text-sm">{t("agent-sync.check.empty")}</p>
      )}

      {report !== null && <CheckReport report={report} />}
    </section>
  );
}
