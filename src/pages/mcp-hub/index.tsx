import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Power, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import {
  mcphubEndpointInfo,
  mcphubSetMode,
  mcphubStart,
  mcphubStatus,
  mcphubStop,
  type EndpointInfo,
  type McpHubMode,
  type McpHubStatus,
} from "@/commands";
import { AppShell } from "@/components/app-shell";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { useDialogFocusRestore } from "@/hooks/use-dialog-focus-restore";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";
import { ServersTab } from "./servers-tab";
import { ToolsTab } from "./tools-tab";
import { LogsTab } from "./logs-tab";
import { TokensTab } from "./tokens-tab";
import { MetricsTab } from "./metrics-tab";
import { SettingsTab } from "./settings-tab";
import { InlineError } from "./ui-bits";

type TabId = "servers" | "tools" | "logs" | "tokens" | "metrics" | "settings";

function formatUptime(ms: number, t: (key: string, vars?: Record<string, unknown>) => string) {
  if (ms < 60_000) return t("mcphub.uptimeSeconds", { seconds: Math.floor(ms / 1000) });
  const minutes = Math.floor(ms / 60_000);
  const hours = Math.floor(minutes / 60);
  return t("mcphub.uptimeFormat", { hours, minutes: minutes % 60 });
}

function StatCell({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-muted-foreground text-xs">{label}</span>
      <span className="font-mono text-sm font-medium tabular-nums">{value}</span>
      {hint && <span className="text-muted-foreground text-[10px]">{hint}</span>}
    </div>
  );
}

export default function McpHubPage() {
  const { t } = useAppTranslation();
  useDialogFocusRestore();

  const [status, setStatus] = useState<McpHubStatus | null>(null);
  const [endpoint, setEndpoint] = useState<EndpointInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [statusError, setStatusError] = useState(false);
  const [endpointError, setEndpointError] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [modeWriting, setModeWriting] = useState<"top" | "settings" | null>(null);
  const [tab, setTab] = useState<TabId>("servers");
  const refreshInFlight = useRef(false);
  const toggleInFlight = useRef(false);

  const refresh = useCallback(
    async (announce = false) => {
      if (refreshInFlight.current) return;
      refreshInFlight.current = true;
      setLoading(true);
      try {
        const [statusResult, endpointResult] = await Promise.allSettled([
          mcphubStatus(),
          mcphubEndpointInfo(),
        ]);
        let ok = true;
        if (statusResult.status === "fulfilled") {
          setStatus(statusResult.value);
          setStatusError(false);
        } else {
          console.error("mcphub status:", statusResult.reason);
          setStatusError(true);
          ok = false;
        }
        if (endpointResult.status === "fulfilled") {
          setEndpoint(endpointResult.value);
          setEndpointError(false);
        } else {
          console.error("mcphub endpoint:", endpointResult.reason);
          setEndpointError(true);
          ok = false;
        }
        if (announce) {
          if (ok) toast.success(t("mcphub.loaded"));
          else toast.error(t("mcphub.loadFailed"));
        }
      } finally {
        refreshInFlight.current = false;
        setLoading(false);
      }
    },
    [t]
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleToggleRun = useCallback(async () => {
    if (!status || toggleInFlight.current || statusError) return;
    toggleInFlight.current = true;
    setToggling(true);
    try {
      if (status.running) {
        await mcphubStop();
        toast.success(t("mcphub.stoppedHub"));
      } else {
        await mcphubStart();
        toast.success(t("mcphub.started"));
      }
      await refresh();
    } catch (error) {
      console.error("mcphub toggle:", error);
      toast.error(status.running ? t("mcphub.stopFailed") : t("mcphub.startFailed"));
    } finally {
      toggleInFlight.current = false;
      setToggling(false);
    }
  }, [refresh, status, statusError, t]);

  const handleModeChange = useCallback(
    async (mode: McpHubMode) => {
      if (!status || status.mode === mode || modeWriting !== null || statusError) return;
      const previous = status.mode;
      setModeWriting("top");
      // Optimistic: the mode round-trips through config.json and a hot-reload.
      setStatus((prev) => (prev ? { ...prev, mode } : prev));
      try {
        await mcphubSetMode(mode);
        toast.success(t("mcphub.modeChanged"));
      } catch (error) {
        console.error("mcphub set mode:", error);
        setStatus((prev) => (prev ? { ...prev, mode: previous } : prev));
        toast.error(t("mcphub.modeChangeFailed"));
      } finally {
        setModeWriting(null);
      }
    },
    [modeWriting, status, statusError, t]
  );

  const handleSettingsWriting = useCallback((writing: boolean) => {
    setModeWriting((prev) => {
      if (writing) return prev === "top" ? prev : "settings";
      return prev === "settings" ? null : prev;
    });
  }, []);

  // Tokens saved: discover avoids re-sending every tool definition (~80 tokens
  // each) and only pays a fixed ~160 token meta-tool overhead.
  const toolCount = status?.toolCount ?? 0;
  const isDiscover = status?.mode === "discover";
  const tokensSaved = isDiscover ? Math.max(0, toolCount * 80 - 160) : 0;
  const tokensSavedValue =
    tokensSaved >= 1000 ? `${(tokensSaved / 1000).toFixed(1)}k` : String(tokensSaved);
  const tokensSavedHint = isDiscover
    ? t("mcphub.tokensSavedHint")
    : t("mcphub.tokensSavedPassthrough");

  const tabs: Array<{ id: TabId; label: string }> = [
    { id: "servers", label: t("mcphub.tabs.servers") },
    { id: "tools", label: t("mcphub.tabs.tools") },
    { id: "logs", label: t("mcphub.tabs.logs") },
    { id: "tokens", label: t("mcphub.tabs.tokens") },
    { id: "metrics", label: t("mcphub.tabs.metrics") },
    { id: "settings", label: t("mcphub.tabs.settings") },
  ];

  const hasStatusError = statusError;
  const hasEndpointError = endpointError;

  return (
    <AppShell>
      <TooltipProvider delayDuration={300}>
        <section className="short:gap-2 @container flex h-full w-full min-w-0 flex-col gap-4 overflow-y-auto">
          {/* Status card */}
          <div className="border-border bg-card text-card-foreground short:p-3 shrink-0 rounded-xl border p-5 shadow-sm">
            {status === null && (hasStatusError || hasEndpointError) ? (
              <InlineError
                message={t("mcphub.loadFailed")}
                onRetry={() => void refresh(true)}
                retrying={loading}
              />
            ) : status === null && loading ? (
              <div className="flex h-24 items-center justify-center gap-2 text-sm">
                <Loader2 className="size-4 animate-spin" />
                {t("mcphub.loading")}
              </div>
            ) : status === null ? (
              <div className="border-border/60 rounded-lg border border-dashed p-8 text-center text-sm">
                <p className="text-muted-foreground">{t("mcphub.loadFailed")}</p>
              </div>
            ) : (
              <div className="short:gap-2 flex flex-col gap-4">
                {hasStatusError && (
                  <InlineError
                    message={t("mcphub.loadFailed")}
                    detail={t("mcphub.staleHint")}
                    onRetry={() => void refresh(true)}
                    retrying={loading}
                  />
                )}
                {!hasStatusError && hasEndpointError && (
                  <InlineError
                    message={t("mcphub.endpointLoadFailed")}
                    onRetry={() => void refresh(true)}
                    retrying={loading}
                  />
                )}
                <div className="flex flex-wrap items-center gap-3">
                  <span
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium",
                      status.running
                        ? "text-foreground bg-emerald-500/15"
                        : "bg-muted text-foreground"
                    )}
                  >
                    <span
                      className={cn(
                        "size-1.5 rounded-full",
                        status.running ? "bg-emerald-500" : "bg-muted-foreground"
                      )}
                    />
                    {status.running ? t("mcphub.running") : t("mcphub.stopped")}
                  </span>

                  <div className="flex min-w-0 items-center gap-1.5 text-xs">
                    <span className="text-muted-foreground shrink-0">{t("mcphub.sseUrl")}:</span>
                    <code className="bg-muted rounded px-1.5 py-0.5 font-mono text-xs wrap-anywhere">
                      {endpoint?.sseUrl ?? "—"}
                    </code>
                  </div>

                  <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-2">
                    <Select
                      value={status.mode}
                      onValueChange={(v) => void handleModeChange(v as McpHubMode)}
                      disabled={
                        !status.running || hasStatusError || toggling || modeWriting !== null
                      }
                    >
                      <SelectTrigger
                        size="sm"
                        className="w-64 max-w-full"
                        aria-label={t("mcphub.mode")}
                        aria-busy={modeWriting === "top"}
                      >
                        <SelectValue placeholder={t("mcphub.mode")} />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          <SelectItem value="discover">{t("mcphub.modeDiscover")}</SelectItem>
                          <SelectItem value="passthrough">{t("mcphub.modePassthrough")}</SelectItem>
                        </SelectGroup>
                      </SelectContent>
                    </Select>

                    <Button
                      variant={status.running ? "outline" : "default"}
                      size="sm"
                      onClick={() => void handleToggleRun()}
                      disabled={toggling || hasStatusError}
                    >
                      {toggling ? (
                        <Loader2 className="size-4 animate-spin" />
                      ) : (
                        <Power className="size-4" />
                      )}
                      {toggling
                        ? status.running
                          ? t("mcphub.stopping")
                          : t("mcphub.starting")
                        : status.running
                          ? t("mcphub.stop")
                          : t("mcphub.start")}
                    </Button>

                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          onClick={() => void refresh(true)}
                          disabled={loading || toggling || modeWriting !== null}
                          aria-label={t("mcphub.refresh")}
                          aria-busy={loading}
                          className="focus-visible:outline-foreground focus-visible:outline-2 focus-visible:outline-offset-2"
                        >
                          <RefreshCw
                            className={cn("size-4", loading && "animate-spin")}
                            aria-hidden
                          />
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent>{t("mcphub.refresh")}</TooltipContent>
                    </Tooltip>
                  </div>
                </div>

                <div className="border-border short:gap-2 short:pt-2 grid grid-cols-2 gap-4 border-t pt-4 @sm:grid-cols-3 @2xl:grid-cols-5">
                  <StatCell
                    label={t("mcphub.statPort")}
                    value={status.port != null ? String(status.port) : "—"}
                  />
                  <StatCell label={t("mcphub.statServers")} value={String(status.serverCount)} />
                  <StatCell label={t("mcphub.statTools")} value={String(toolCount)} />
                  <StatCell
                    label={t("mcphub.statUptime")}
                    value={status.running ? formatUptime(status.uptimeMs, t) : "—"}
                  />
                  <StatCell
                    label={t("mcphub.statTokensSaved")}
                    value={tokensSavedValue}
                    hint={tokensSavedHint}
                  />
                </div>
              </div>
            )}
          </div>

          {/* Tabs */}
          <Tabs
            value={tab}
            onValueChange={(value) => setTab(value as TabId)}
            className="border-border bg-card text-card-foreground flex min-h-60 flex-1 flex-col gap-0 rounded-xl border shadow-sm"
          >
            <div className="border-border flex min-h-11 shrink-0 items-center border-b px-2">
              <TabsList className="page-tabs h-auto w-full min-w-0 flex-1 justify-start gap-1 overflow-x-auto rounded-none bg-transparent p-1">
                {tabs.map((tabDef) => (
                  <TabsTrigger
                    key={tabDef.id}
                    value={tabDef.id}
                    className="text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-foreground data-[state=active]:text-foreground shrink-0 rounded-none px-3 py-1.5 focus-visible:ring-0 focus-visible:outline-2 focus-visible:outline-offset-2 data-[state=active]:bg-transparent data-[state=active]:shadow-none"
                  >
                    {tabDef.label}
                  </TabsTrigger>
                ))}
              </TabsList>
            </div>

            <TabsContent value="servers" className="flex min-h-0 flex-1 flex-col overflow-auto p-4">
              <ServersTab onChanged={() => void refresh()} />
            </TabsContent>
            <TabsContent value="tools" className="flex min-h-0 flex-1 flex-col overflow-auto p-4">
              <ToolsTab />
            </TabsContent>
            <TabsContent value="logs" className="flex min-h-0 flex-1 flex-col overflow-auto p-4">
              <LogsTab />
            </TabsContent>
            <TabsContent value="tokens" className="flex min-h-0 flex-1 flex-col overflow-auto p-4">
              <TokensTab />
            </TabsContent>
            <TabsContent value="metrics" className="flex min-h-0 flex-1 flex-col overflow-auto p-4">
              <MetricsTab />
            </TabsContent>
            <TabsContent
              value="settings"
              className="flex min-h-0 flex-1 flex-col overflow-auto p-4"
            >
              <SettingsTab
                activeMode={status && !hasStatusError ? status.mode : undefined}
                topModeBusy={modeWriting === "top"}
                onWriteStateChange={handleSettingsWriting}
                onChanged={() => void refresh()}
              />
            </TabsContent>
          </Tabs>
        </section>
      </TooltipProvider>
    </AppShell>
  );
}
