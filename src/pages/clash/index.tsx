import { useCallback, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { Loader2, Play, Square, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import {
  clashCoreStart,
  clashCoreStop,
  clashRuntime,
  clashSetMode,
  clashSummary,
  clashSysProxy,
  clashSysProxySet,
  type ClashRuntime,
  type ClashSummary,
  type ClashSysProxyStatus,
} from "@/commands";
import { RuntimeInstaller } from "@/components/runtime/runtime-installer";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";
import { ConnectionsTab } from "./connections";
import { HomeTab } from "./home";
import { LogsTab } from "./logs";
import { ProxiesTab } from "./proxies";
import { RulesTab } from "./rules";
import { SettingsTab } from "./settings";
import { StaleNote, errorText, type CoreStatus } from "./shared";
import { SubscriptionsTab } from "./subscriptions";
import { TestTab } from "./test";

const RUNTIME_POLL_MS = 3000;

type TopTab =
  | "home"
  | "settings"
  | "subscriptions"
  | "proxies"
  | "rules"
  | "connections"
  | "logs"
  | "test"
  | "runtime";

export default function ClashPage() {
  const { t } = useAppTranslation();

  const [summary, setSummary] = useState<ClashSummary | null>(null);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(true);
  const [summaryUpdatedAt, setSummaryUpdatedAt] = useState<number | null>(null);
  const [tab, setTab] = useState<TopTab>("home");
  const [busy, setBusy] = useState(false);
  const [runtime, setRuntime] = useState<ClashRuntime | null>(null);
  const [sysProxy, setSysProxy] = useState<ClashSysProxyStatus | null>(null);
  const [sysProxyError, setSysProxyError] = useState<string | null>(null);
  const [proxyBusy, setProxyBusy] = useState(false);

  const refresh = useCallback(async () => {
    setSummaryLoading(true);
    try {
      const next = await clashSummary();
      setSummary(next);
      setSummaryError(null);
      setSummaryUpdatedAt(Date.now());
    } catch (error) {
      console.error("Failed to load Clash summary:", error);
      setSummaryError(errorText(error));
    } finally {
      setSummaryLoading(false);
    }
  }, []);

  // The core owns both pieces of runtime state, and either can change without
  // this page asking: a restart, a hot reload, another program touching the
  // registry. Polling keeps the bar honest about what is actually in force.
  const refreshRuntime = useCallback(async () => {
    try {
      setRuntime(await clashRuntime());
    } catch {
      // No controller answer means no core to describe; the bar says so rather
      // than showing a mode nobody is enforcing.
      setRuntime(null);
    }
    try {
      setSysProxy(await clashSysProxy());
      setSysProxyError(null);
    } catch (error) {
      console.error("Failed to read the system proxy:", error);
      // Keep the last reading visible, but flag it so it is not mistaken for
      // the current state.
      setSysProxyError(errorText(error));
    }
  }, []);

  useEffect(() => {
    void refresh();
    void refreshRuntime();
    const timer = window.setInterval(() => void refreshRuntime(), RUNTIME_POLL_MS);
    return () => window.clearInterval(timer);
  }, [refresh, refreshRuntime]);

  // The engine reports compile and watcher events; the page only needs to know
  // that something moved so the status line stays honest.
  useEffect(() => {
    const unlisten = listen("clash:prism", () => {
      void refresh();
    });
    return () => {
      void unlisten.then((off) => off());
    };
  }, [refresh]);

  const toggleCore = useCallback(async () => {
    if (!summary) return;
    setBusy(true);
    try {
      if (summary.core.running) {
        await clashCoreStop();
        toast.success(t("clash.messages.coreStopped"));
      } else {
        await clashCoreStart();
        toast.success(t("clash.messages.coreStarted"));
      }
      await refresh();
      await refreshRuntime();
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setBusy(false);
    }
  }, [refresh, refreshRuntime, summary, t]);

  const changeMode = useCallback(
    async (mode: string) => {
      try {
        await clashSetMode(mode);
      } catch (error) {
        toast.error(errorText(error));
      }
      await refreshRuntime();
    },
    [refreshRuntime]
  );

  const toggleSysProxy = useCallback(
    async (enabled: boolean) => {
      setProxyBusy(true);
      try {
        await clashSysProxySet(enabled);
      } catch (error) {
        toast.error(errorText(error));
      } finally {
        setProxyBusy(false);
        await refreshRuntime();
      }
    },
    [refreshRuntime]
  );

  const core = summary?.core;
  // Unknown until the first summary answers; tabs must not report "stopped".
  const running: boolean | null = summary ? Boolean(core?.running) : null;
  const coreStatus: CoreStatus = summary
    ? core?.running
      ? "running"
      : "stopped"
    : summaryLoading
      ? "loading"
      : "unknown";

  return (
    <div className="flex h-full min-h-0 w-full flex-1 flex-col">
      {/* The window's own title bar already names this page, so the page spends
          its first row on what changes: where you are and whether the core is up. */}
      <header className="flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-2">
        <nav
          aria-label={t("clash.topTabs.label")}
          className="bg-muted/70 flex max-w-full flex-wrap items-center gap-0.5 rounded-lg p-0.5"
        >
          {(
            [
              { value: "home", label: t("clash.topTabs.home") },
              { value: "settings", label: t("clash.topTabs.settings") },
              { value: "subscriptions", label: t("clash.topTabs.subscriptions") },
              { value: "proxies", label: t("clash.topTabs.proxies") },
              { value: "rules", label: t("clash.topTabs.rules") },
              { value: "connections", label: t("clash.topTabs.connections") },
              { value: "logs", label: t("clash.topTabs.logs") },
              { value: "test", label: t("clash.topTabs.test") },
              { value: "runtime", label: t("clash.topTabs.runtime") },
            ] as { value: TopTab; label: string }[]
          ).map((option) => {
            const active = tab === option.value;
            return (
              <button
                key={option.value}
                type="button"
                aria-current={active ? "page" : undefined}
                onClick={() => setTab(option.value)}
                className={cn(
                  "focus-visible:outline-foreground relative rounded-md px-3 py-1.5 text-sm transition-colors outline-none focus-visible:outline-2 focus-visible:outline-offset-2",
                  active
                    ? "bg-background text-foreground font-medium shadow-sm"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                {option.label}
                {active && (
                  <span
                    aria-hidden="true"
                    className="bg-primary absolute inset-x-2 -bottom-0.5 h-0.5 rounded-full"
                  />
                )}
              </button>
            );
          })}
        </nav>

        <div className="ml-auto flex min-w-0 items-center gap-2">
          {!summary && summaryLoading && (
            <span role="status" className="text-muted-foreground flex items-center gap-1.5 text-xs">
              <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
              {t("clash.core.checking")}
            </span>
          )}
          {!summary && !summaryLoading && summaryError && (
            <span className="flex min-w-0 items-center gap-1.5 text-xs">
              <TriangleAlert aria-hidden="true" className="size-3.5 shrink-0" />
              <span className="max-w-40 truncate" title={summaryError}>
                {t("clash.core.unknown")}
              </span>
              <Button size="xs" variant="outline" onClick={() => void refresh()}>
                {t("clash.actions.retry")}
              </Button>
            </span>
          )}
          {summary && summaryError && (
            <>
              <StaleNote updatedAt={summaryUpdatedAt} error={summaryError} />
              <Button
                size="xs"
                variant="outline"
                disabled={summaryLoading}
                onClick={() => void refresh()}
              >
                {t("clash.actions.retry")}
              </Button>
            </>
          )}
          {core && !core.binary.found && (
            <button
              type="button"
              onClick={() => setTab("runtime")}
              title={t("clash.topTabs.runtime")}
              className="focus-visible:outline-foreground rounded-md outline-none focus-visible:outline-2 focus-visible:outline-offset-2"
            >
              <Badge variant="destructive">{t("clash.core.missing")}</Badge>
            </button>
          )}
          {core?.binary.found && (
            <span
              className="flex items-center gap-1.5 text-xs"
              title={running && core.pid ? `pid ${core.pid}` : undefined}
            >
              <span
                aria-hidden="true"
                className={cn(
                  "size-1.5 rounded-full",
                  running ? "bg-emerald-500" : "bg-muted-foreground"
                )}
              />
              <span className={running ? "text-foreground" : "text-muted-foreground"}>
                {running ? t("clash.core.running") : t("clash.core.stopped")}
              </span>
              {running && core.pid ? (
                <span className="text-muted-foreground font-mono text-[11px] tabular-nums">
                  {core.pid}
                </span>
              ) : null}
            </span>
          )}
          {core && running && !core.apiReachable && (
            // The process is alive but its REST API is not: usually a controller
            // port another Clash client got to first. Say so here instead of
            // letting the proxies tab fail with a bare 401.
            <Badge variant="destructive" title={core.apiError ?? undefined}>
              {t("clash.core.apiUnavailable")}
            </Badge>
          )}
          <Button
            size="sm"
            variant={running ? "outline" : "default"}
            disabled={busy || !core || running === null}
            aria-busy={busy}
            onClick={toggleCore}
          >
            {busy ? (
              <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
            ) : running ? (
              <Square aria-hidden="true" className="size-3.5" />
            ) : (
              <Play aria-hidden="true" className="size-3.5" />
            )}
            {running ? t("clash.actions.stop") : t("clash.actions.start")}
          </Button>
        </div>
      </header>

      {/* The mode switch and the system proxy switch are both properties of the
          running core; the home page is where the user sees its state, so both
          live there rather than in a bar on every tab. */}

      {tab === "home" && (
        <HomeTab
          coreStatus={coreStatus}
          mode={runtime?.mode ?? null}
          sysProxy={sysProxy}
          sysProxyError={sysProxyError}
          proxyBusy={proxyBusy}
          coreVersion={core?.binary.version ?? null}
          mixedPort={runtime?.mixedPort ?? null}
          onToggleSysProxy={toggleSysProxy}
          onChangeMode={changeMode}
          onOpenProxies={() => setTab("proxies")}
        />
      )}
      {/* Kept mounted: an unsaved edit survives a trip to another tab. */}
      <div className={cn("flex min-h-0 flex-1", tab !== "settings" && "hidden")}>
        <SettingsTab summary={summary} refresh={refresh} />
      </div>
      {tab === "subscriptions" && (
        <SubscriptionsTab
          activeProfile={summary?.activeProfile ?? null}
          profiles={summary?.profiles ?? []}
          profilesKnown={summary !== null}
          refresh={refresh}
        />
      )}
      {tab === "proxies" && (
        <ProxiesTab running={running} mode={runtime?.mode ?? null} onChangeMode={changeMode} />
      )}
      {tab === "rules" && <RulesTab running={running} />}
      {tab === "connections" && <ConnectionsTab running={running} />}
      {tab === "logs" && <LogsTab />}
      {/* Kept mounted: test results are local state and would otherwise be lost
          every time the user looks at another tab. */}
      <div className={cn("flex min-h-0 flex-1", tab !== "test" && "hidden")}>
        <TestTab running={running} />
      </div>
      {tab === "runtime" && (
        <div className="min-h-0 flex-1 overflow-auto p-4">
          <div className="mx-auto max-w-2xl">
            <RuntimeInstaller
              kind="clash"
              title={t("runtime.clash.title")}
              description={t("runtime.clash.description")}
              version={core?.binary.version ?? null}
              onInstalled={() => void refresh()}
            />
          </div>
        </div>
      )}
    </div>
  );
}
