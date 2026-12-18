import { RefreshCw } from "lucide-react";
import { useEffect, useRef } from "react";
import { AppShell } from "@/components/app-shell";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useDialogFocusRestore } from "@/hooks/use-dialog-focus-restore";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { CheckTab } from "./check-tab";
import { AgentSyncPageProvider, useAgentSyncPage } from "./context";
import { DecisionTab } from "./decision-tab";
import { GlobalTab } from "./global-tab";
import { HistoryTab } from "./history-tab";
import { InstallTab } from "./install-tab";
import { ProjectAssetsTab } from "./project-assets-tab";
import { ProjectTab } from "./project-tab";
import { UninstallTab } from "./uninstall-tab";

/**
 * The AI config sync page shell: the header and the eight tabs. All backend
 * state lives in `AgentSyncPageProvider`, so the tabs share one status, one
 * asset list and one scan index, and a refresh anywhere updates every tab.
 * The tab value is context state so other tabs can navigate programmatically
 * (for example the workspace's Install button).
 */
export default function AiConfigPage() {
  useDialogFocusRestore();
  return (
    <AppShell>
      <AgentSyncPageProvider>
        <AiConfigContent />
      </AgentSyncPageProvider>
    </AppShell>
  );
}

function AiConfigContent() {
  const { t } = useAppTranslation();
  const { status, scan, tab, setTab, refreshAll, refreshingAll } = useAgentSyncPage();
  const tabListRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const active = tabListRef.current?.querySelector<HTMLElement>(
      '[data-slot="tabs-trigger"][data-state="active"]'
    );
    active?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [tab]);

  const handleTabChange = (value: string) => {
    setTab(value);
    if (value === "decision") {
      scan.refresh();
    } else if (value !== "global") {
      status.refresh();
    }
  };

  const pendingDecisions =
    scan.data?.assets.filter(
      (asset) =>
        asset.status !== "unchanged" && asset.status !== "removed" && asset.decision === "pending"
    ).length ?? 0;

  return (
    <TooltipProvider delayDuration={300}>
      <div className="short:gap-2 flex h-full min-h-0 w-full min-w-0 flex-col gap-4">
        <header className="flex shrink-0 items-start justify-between gap-4">
          <div className="flex min-w-0 flex-col gap-1">
            <h1 className="truncate text-xl font-semibold tracking-tight">
              {t("agent-sync.title")}
            </h1>
            <p className="text-muted-foreground short:sr-only text-sm">
              {t("agent-sync.subtitle")}
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={refreshAll}
            disabled={refreshingAll}
            aria-busy={refreshingAll}
          >
            <RefreshCw className={refreshingAll ? "animate-spin" : undefined} />
            {refreshingAll ? t("agent-sync.refreshingAll") : t("agent-sync.refreshAll")}
          </Button>
        </header>

        <Tabs
          value={tab}
          onValueChange={handleTabChange}
          className="short:gap-2 flex min-h-0 min-w-0 flex-1 flex-col gap-3"
        >
          <div
            ref={tabListRef}
            className="@container max-w-full min-w-0 shrink-0 overflow-x-auto p-0.5"
          >
            <TabsList
              aria-label={t("agent-sync.title")}
              className="page-tabs shrink-0 @max-2xl:min-w-full @max-2xl:[&>button]:flex-auto @max-2xl:[&>button]:px-0.5 @max-[36rem]:[&>button]:text-xs"
            >
              <TabsTrigger value="global">{t("agent-sync.tabs.global")}</TabsTrigger>
              <TabsTrigger value="install">{t("agent-sync.tabs.install")}</TabsTrigger>
              <TabsTrigger value="project">{t("agent-sync.tabs.project")}</TabsTrigger>
              <TabsTrigger value="project-assets">{t("agent-sync.tabs.projectAssets")}</TabsTrigger>
              <TabsTrigger value="decision">
                {t("agent-sync.tabs.decision")}
                {pendingDecisions > 0 && (
                  <span
                    className="bg-primary/15 text-primary rounded-full px-1.5 text-[10px] font-medium tabular-nums"
                    title={t("agent-sync.tabs.pendingGlobal", { count: pendingDecisions })}
                    aria-label={t("agent-sync.tabs.pendingGlobal", { count: pendingDecisions })}
                  >
                    {pendingDecisions}
                  </span>
                )}
              </TabsTrigger>
              <TabsTrigger value="uninstall">{t("agent-sync.tabs.uninstall")}</TabsTrigger>
              <TabsTrigger value="check">{t("agent-sync.tabs.check")}</TabsTrigger>
              <TabsTrigger value="history">{t("agent-sync.tabs.history")}</TabsTrigger>
            </TabsList>
          </div>

          <TabsContent value="global" className="relative min-h-0 flex-1 overflow-y-auto">
            <GlobalTab />
          </TabsContent>

          <TabsContent value="install" className="relative min-h-0 flex-1 overflow-y-auto">
            <InstallTab />
          </TabsContent>

          <TabsContent value="project" className="relative min-h-0 flex-1 overflow-y-auto">
            <ProjectTab />
          </TabsContent>

          <TabsContent value="project-assets" className="relative min-h-0 flex-1 overflow-y-auto">
            <ProjectAssetsTab />
          </TabsContent>

          <TabsContent value="decision" className="relative min-h-0 flex-1 overflow-y-auto">
            <DecisionTab />
          </TabsContent>

          <TabsContent value="uninstall" className="relative min-h-0 flex-1 overflow-y-auto">
            <UninstallTab />
          </TabsContent>

          <TabsContent value="check" className="relative min-h-0 flex-1 overflow-y-auto">
            <CheckTab />
          </TabsContent>

          <TabsContent
            value="history"
            className="@container relative min-h-0 flex-1 overflow-y-auto"
          >
            <HistoryTab />
          </TabsContent>
        </Tabs>
      </div>
    </TooltipProvider>
  );
}
