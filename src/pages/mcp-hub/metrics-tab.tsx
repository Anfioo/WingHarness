import { useCallback, useEffect, useRef, useState } from "react";
import { Activity, Loader2, Radio, Timer } from "lucide-react";
import { mcphubMetrics, type MetricsView } from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { Badge, InlineError } from "./ui-bits";

function formatUptimeHms(totalSecs: number): string {
  const s = Math.max(0, Math.floor(totalSecs));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${h}h ${m}m ${sec}s`;
}

function formatAgo(ts: number | undefined, language: string, justNow: string): string {
  if (!ts) return "—";
  const diff = Math.max(0, Date.now() - ts);
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return justNow;
  const formatter = new Intl.RelativeTimeFormat(language, { numeric: "auto" });
  if (minutes < 60) return formatter.format(-minutes, "minute");
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return formatter.format(-hours, "hour");
  return formatter.format(-Math.floor(hours / 24), "day");
}

function GlobalCard({
  icon,
  label,
  value,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
}) {
  return (
    <div className="border-border bg-muted/30 flex flex-col gap-1.5 rounded-lg border p-4">
      <div className="text-muted-foreground flex items-center gap-1.5 text-xs">
        {icon}
        {label}
      </div>
      <div className="font-mono text-2xl font-semibold tabular-nums">{value}</div>
    </div>
  );
}

export function MetricsTab() {
  const { t, language } = useAppTranslation();
  const [metrics, setMetrics] = useState<MetricsView | null>(null);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const timerRef = useRef<number | null>(null);
  const inFlightRef = useRef(false);

  const load = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    try {
      const data = await mcphubMetrics();
      setMetrics(data);
      setLoadError(false);
    } catch (error) {
      console.error("mcphub metrics:", error);
      setLoadError(true);
    } finally {
      inFlightRef.current = false;
      setLoading(false);
      setLoaded(true);
      setRetrying(false);
    }
  }, []);

  useEffect(() => {
    void load();
    timerRef.current = window.setInterval(() => void load(), 5000);
    return () => {
      if (timerRef.current != null) window.clearInterval(timerRef.current);
    };
  }, [load]);

  const handleRetry = () => {
    if (inFlightRef.current) return;
    setRetrying(true);
    void load();
  };

  if (!loaded && loading) {
    return (
      <div className="flex h-32 items-center justify-center gap-2 text-sm">
        <Loader2 className="size-4 animate-spin" />
        {t("mcphub.loading")}
      </div>
    );
  }

  if (metrics === null) {
    if (loadError) {
      return (
        <InlineError
          message={t("mcphub.metrics.loadFailed")}
          onRetry={handleRetry}
          retrying={retrying}
        />
      );
    }
    return (
      <div className="border-border/60 rounded-lg border border-dashed p-8 text-center text-sm">
        <p className="text-muted-foreground">{t("mcphub.metrics.empty")}</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {loadError && (
        <InlineError
          message={t("mcphub.metrics.loadFailed")}
          detail={t("mcphub.staleHint")}
          onRetry={handleRetry}
          retrying={retrying}
        />
      )}

      {/* Global metrics */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <GlobalCard
          icon={<Activity className="size-3.5" aria-hidden />}
          label={t("mcphub.metrics.totalRequests")}
          value={String(metrics.totalRequests)}
        />
        <GlobalCard
          icon={<Radio className="size-3.5" aria-hidden />}
          label={t("mcphub.metrics.activeSessions")}
          value={String(metrics.activeSessions)}
        />
        <GlobalCard
          icon={<Timer className="size-3.5" aria-hidden />}
          label={t("mcphub.metrics.uptime")}
          value={formatUptimeHms(metrics.uptimeSecs)}
        />
      </div>

      {/* Per-server metrics */}
      {metrics.servers.length === 0 ? (
        <div className="border-border/60 rounded-lg border border-dashed p-8 text-center text-sm">
          <p className="text-muted-foreground">{t("mcphub.metrics.noServers")}</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
          {metrics.servers.map((s) => (
            <div key={s.name} className="border-border flex flex-col gap-2.5 rounded-lg border p-4">
              <div className="flex flex-wrap items-center justify-between gap-1">
                <span className="min-w-0 font-mono text-sm font-medium break-all">{s.name}</span>
                <div className="flex shrink-0 flex-wrap gap-1">
                  {s.running && (
                    <Badge tone={s.healthy ? "green" : "amber"}>
                      {s.healthy ? t("mcphub.metrics.healthy") : t("mcphub.metrics.unhealthy")}
                    </Badge>
                  )}
                  <Badge tone={s.running ? "green" : "gray"}>
                    {s.running ? t("mcphub.metrics.running") : t("mcphub.metrics.stopped")}
                  </Badge>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="flex flex-col">
                  <span className="text-muted-foreground text-xs">
                    {t("mcphub.metrics.requests")}
                  </span>
                  <span className="font-mono text-sm font-medium tabular-nums">{s.requests}</span>
                </div>
                <div className="flex flex-col">
                  <span className="text-muted-foreground text-xs">
                    {t("mcphub.metrics.errors")}
                  </span>
                  <span className="font-mono text-sm font-medium tabular-nums">{s.errors}</span>
                </div>
                <div className="flex flex-col">
                  <span className="text-muted-foreground text-xs">
                    {t("mcphub.metrics.avgLatency")}
                  </span>
                  <span className="font-mono text-sm font-medium tabular-nums">
                    {s.avgLatencyMs != null ? `${s.avgLatencyMs} ms` : "—"}
                  </span>
                </div>
              </div>
              <div className="text-muted-foreground flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-xs">
                <span className="min-w-0 break-words">{t("mcphub.metrics.lastCall")}</span>
                <span className="font-mono whitespace-nowrap tabular-nums">
                  {formatAgo(s.lastCallAt ?? undefined, language, t("mcphub.metrics.justNow"))}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
