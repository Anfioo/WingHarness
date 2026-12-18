// The scheduled-sync bar: one compact line for the switch, the interval and
// the last run. Only `intervalMinutes` is exposed — the engine runs its own
// one-minute check loop while the app is running.

import { AlertTriangle, CalendarClock, RefreshCw, Save } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  agentSyncErrorKey,
  agentSyncScheduleSet,
  isAgentSyncError,
  type AgentSyncActionError,
} from "@/commands";
import { ToneBadge, formatTime } from "@/components/agent-sync/display";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useAgentSyncPage } from "./context";

export function SchedulePanel() {
  const { t, language } = useAppTranslation();
  const { status } = useAgentSyncPage();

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
      toast.success(t("agent-sync.schedule.saved"));
    } catch (cause: unknown) {
      console.error("Agent-sync schedule save failed:", cause);
      const code = isAgentSyncError(cause) ? cause.code : "unknown";
      setSaveError(code);
      toast.error(t(agentSyncErrorKey(code)));
    } finally {
      setSaving(false);
    }
  };

  if (status.loading && settings === null) {
    return (
      <section className="bg-card shadow-soft flex shrink-0 items-center gap-3 rounded-lg border px-4 py-2.5">
        <Skeleton className="h-4 w-32" />
        <Skeleton className="h-4 w-20" />
        <Skeleton className="ml-auto h-4 w-48" />
      </section>
    );
  }

  if (settings === null) return null;

  return (
    <section className="bg-card shadow-soft short:gap-y-1 short:py-1.5 flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border px-4 py-2 text-xs">
      <div className="flex items-center gap-1.5">
        <CalendarClock className="text-muted-foreground size-4" />
        <span className="text-sm font-medium">{t("agent-sync.schedule.title")}</span>
      </div>

      <label className="flex cursor-pointer items-center gap-2">
        <Switch
          id="agent-sync-schedule-enabled"
          checked={enabled}
          onCheckedChange={setEnabled}
          disabled={saving}
        />
        <span className="text-muted-foreground">{t("agent-sync.schedule.enabled")}</span>
      </label>

      <div className="flex items-center gap-1.5">
        <Input
          id="agent-sync-schedule-interval"
          type="number"
          min={1}
          step={1}
          inputMode="numeric"
          aria-label={t("agent-sync.schedule.interval")}
          className="h-7 w-16 text-xs"
          value={interval}
          onChange={(event) => setIntervalValue(event.target.value)}
          disabled={saving}
        />
        <span className="text-muted-foreground">{t("agent-sync.schedule.minutes")}</span>
      </div>

      {dirty && (
        <Button size="xs" onClick={() => void handleSave()} disabled={!canSave}>
          {saving ? <RefreshCw className="animate-spin" /> : <Save />}
          {saving ? t("agent-sync.schedule.saving") : t("agent-sync.schedule.save")}
        </Button>
      )}

      <div className="text-muted-foreground ml-auto flex min-w-0 items-center gap-1.5">
        <span>{t("agent-sync.schedule.lastSync")}:</span>
        {lastSync === null ? (
          <span>{t("agent-sync.schedule.never")}</span>
        ) : (
          <>
            <span className="tabular-nums">{formatTime(lastSync.at, language)}</span>
            <ToneBadge tone={lastSyncOk ? "emerald" : "amber"}>
              {lastSyncOk
                ? t("agent-sync.schedule.resultOk")
                : t("agent-sync.schedule.resultFailed")}
            </ToneBadge>
            {lastSync.message && (
              <span className="max-w-64 truncate" title={lastSync.message}>
                {lastSync.message}
              </span>
            )}
          </>
        )}
      </div>

      {saveError !== null && (
        <p className="text-foreground flex w-full items-start gap-1.5 text-xs break-words">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-red-600 dark:text-red-400" />
          <span className="min-w-0 flex-1">{t(agentSyncErrorKey(saveError))}</span>
        </p>
      )}
      {!validInterval && (
        <p className="text-foreground flex w-full items-start gap-1.5 text-xs break-words">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-red-600 dark:text-red-400" />
          <span className="min-w-0 flex-1">{t("agent-sync.schedule.invalidInterval")}</span>
        </p>
      )}
    </section>
  );
}
