// The scheduled-sync panel: the enable switch, the interval in whole minutes
// and the last sync record. Only `intervalMinutes` is exposed — the engine runs
// its own one-minute check loop while the app is running, so no cron expression
// exists anywhere in this UI.

import { AlertTriangle, RefreshCw, Save } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  agentSyncErrorKey,
  agentSyncScheduleSet,
  isAgentSyncError,
  type AgentSyncActionError,
} from "@/commands";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useAgentSyncStatus } from "@/hooks/use-agent-sync-status";

function formatSyncTime(value: number, language: string): string {
  if (!value) return "—";
  try {
    return new Date(value * 1000).toLocaleString(language);
  } catch {
    return new Date(value * 1000).toLocaleString();
  }
}

export function SchedulePanel() {
  const { t, language } = useAppTranslation();
  const status = useAgentSyncStatus();

  const [enabled, setEnabled] = useState(false);
  const [interval, setIntervalValue] = useState("60");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<AgentSyncActionError | null>(null);

  const settings = status.data?.global.schedule ?? null;
  const lastSync = status.data?.global.lastSync ?? null;

  useEffect(() => {
    if (settings === null) return;
    setEnabled(settings.enabled);
    setIntervalValue(String(settings.intervalMinutes));
  }, [settings]);

  const minutes = Number(interval.trim());
  const validInterval = Number.isInteger(minutes) && minutes > 0;
  const dirty =
    settings !== null && (enabled !== settings.enabled || minutes !== settings.intervalMinutes);
  const canSave = settings !== null && validInterval && dirty && !saving;
  const lastSyncOk = lastSync !== null && lastSync.result === "ok";

  const handleSave = async () => {
    if (!validInterval) return;

    setSaving(true);
    setSaveError(null);

    try {
      const saved = await agentSyncScheduleSet({ enabled, intervalMinutes: minutes });
      setEnabled(saved.enabled);
      setIntervalValue(String(saved.intervalMinutes));
      status.refresh();
    } catch (cause: unknown) {
      console.error("Agent-sync schedule save failed:", cause);
      const code = isAgentSyncError(cause) ? cause.code : "unknown";
      setSaveError(code);
      toast.error(t(agentSyncErrorKey(code)));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="border-border bg-card shadow-soft space-y-4 rounded-lg border p-4">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-medium">{t("agent-sync.schedule.title")}</h2>
        <Button variant="outline" size="sm" onClick={status.refresh} disabled={status.loading}>
          <RefreshCw className={status.loading ? "animate-spin" : undefined} />
          {t("agent-sync.common.refresh")}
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

      {status.loading && settings === null && (
        <p className="text-muted-foreground text-sm">{t("agent-sync.loading")}</p>
      )}

      {settings !== null && (
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <Switch
              id="agent-sync-schedule-enabled"
              checked={enabled}
              onCheckedChange={setEnabled}
              disabled={saving}
            />
            <Label htmlFor="agent-sync-schedule-enabled">{t("agent-sync.schedule.enabled")}</Label>
          </div>

          <div className="space-y-1.5 sm:max-w-sm">
            <Label htmlFor="agent-sync-schedule-interval">
              {t("agent-sync.schedule.interval")}
            </Label>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                id="agent-sync-schedule-interval"
                type="number"
                min={1}
                step={1}
                inputMode="numeric"
                className="w-32"
                value={interval}
                onChange={(event) => setIntervalValue(event.target.value)}
                disabled={saving}
              />
              <Button size="sm" onClick={() => void handleSave()} disabled={!canSave}>
                {saving ? <RefreshCw className="animate-spin" /> : <Save />}
                {saving ? t("agent-sync.schedule.saving") : t("agent-sync.schedule.save")}
              </Button>
            </div>
            <p className="text-muted-foreground text-xs">{t("agent-sync.schedule.intervalHint")}</p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="text-muted-foreground">{t("agent-sync.schedule.lastSync")}:</span>
            {lastSync === null ? (
              <span className="text-muted-foreground">{t("agent-sync.schedule.never")}</span>
            ) : (
              <>
                <span className="tabular-nums">{formatSyncTime(lastSync.at, language)}</span>
                <Badge
                  variant="outline"
                  className={
                    lastSyncOk
                      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                      : "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400"
                  }
                >
                  {lastSyncOk
                    ? t("agent-sync.schedule.resultOk")
                    : t("agent-sync.schedule.resultFailed")}
                </Badge>
                {lastSync.message && (
                  <span className="text-muted-foreground min-w-0 break-all">
                    {lastSync.message}
                  </span>
                )}
              </>
            )}
          </div>

          {saveError !== null && (
            <p className="text-destructive text-xs">{t(agentSyncErrorKey(saveError))}</p>
          )}
        </div>
      )}
    </section>
  );
}
