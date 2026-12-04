import { listen } from "@tauri-apps/api/event";
import { RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { AppShell } from "@/components/app-shell";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  AGENT_SYNC_PUBLISH_EVENT,
  AGENT_SYNC_STATUS_EVENT,
  AGENT_SYNC_SYNC_EVENT,
  agentSyncErrorKey,
  type AgentSyncPublishEvent,
  type AgentSyncStatusEvent,
  type AgentSyncSyncEvent,
} from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useAgentSyncStatus } from "@/hooks/use-agent-sync-status";
import { CheckTab } from "./check-tab";
import { GlobalTab } from "./global-tab";
import { InstallPanel } from "./install-panel";
import { EMPTY_PROJECT_DRAFT, ProjectTab, type ProjectDraft } from "./project-tab";
import { SchedulePanel } from "./schedule-panel";
import { UninstallTab } from "./uninstall-tab";

const SYNC_STEP_KEYS: Record<string, string> = {
  pulled: "agent-sync.events.pulled",
  "up-to-date": "agent-sync.events.upToDate",
  "needs-confirm": "agent-sync.events.needsConfirm",
};

/**
 * The AI config sync page shell: the header, the repository status line and
 * the three tabs. The tab bodies are owned by F1/F2; this file only composes
 * them and subscribes to the three `agent-sync:*` events.
 */
export default function AiConfigPage() {
  const { t } = useAppTranslation();
  const status = useAgentSyncStatus();
  const [eventMessage, setEventMessage] = useState<string | null>(null);
  // The project form lives here so switching tabs does not discard it.
  const [projectDraft, setProjectDraft] = useState<ProjectDraft>(EMPTY_PROJECT_DRAFT);

  useEffect(() => {
    const unlisteners = Promise.all([
      listen<AgentSyncStatusEvent>(AGENT_SYNC_STATUS_EVENT, ({ payload }) => {
        setEventMessage(payload.message ?? null);
      }),
      listen<AgentSyncPublishEvent>(AGENT_SYNC_PUBLISH_EVENT, ({ payload }) => {
        setEventMessage(
          payload.step === "published"
            ? t("agent-sync.events.published", { version: payload.version ?? "" })
            : null
        );
      }),
      listen<AgentSyncSyncEvent>(AGENT_SYNC_SYNC_EVENT, ({ payload }) => {
        const key = SYNC_STEP_KEYS[payload.step];
        setEventMessage(key ? t(key) : null);
      }),
    ]);

    return () => {
      void unlisteners.then((offs) => offs.forEach((off) => off()));
    };
  }, [t]);

  const repo = status.data?.repo;

  return (
    <AppShell>
      <div className="flex min-h-0 w-full min-w-0 flex-1 flex-col gap-4">
        <header className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-xl font-semibold">{t("agent-sync.title")}</h1>
            <p className="text-muted-foreground text-sm">{t("agent-sync.subtitle")}</p>
            <div className="text-muted-foreground flex flex-wrap items-center gap-2 text-xs">
              {status.loading && <span>{t("agent-sync.loading")}</span>}
              {!status.loading && status.error && (
                <span className="text-destructive">{t(agentSyncErrorKey(status.error))}</span>
              )}
              {!status.loading && !status.error && repo && (
                <span>
                  {repo.path} · {repo.branch} ·{" "}
                  {repo.clean ? t("agent-sync.repo.clean") : t("agent-sync.repo.dirty")}
                </span>
              )}
              {eventMessage && <span>· {eventMessage}</span>}
            </div>
          </div>
          <Button variant="outline" size="sm" onClick={status.refresh} disabled={status.loading}>
            <RefreshCw className={status.loading ? "animate-spin" : undefined} />
            {status.loading ? t("agent-sync.refreshing") : t("agent-sync.refresh")}
          </Button>
        </header>

        <Tabs defaultValue="global" className="flex min-h-0 flex-1 flex-col">
          <TabsList>
            <TabsTrigger value="global">{t("agent-sync.tabs.global")}</TabsTrigger>
            <TabsTrigger value="project">{t("agent-sync.tabs.project")}</TabsTrigger>
            <TabsTrigger value="uninstall">{t("agent-sync.tabs.uninstall")}</TabsTrigger>
            <TabsTrigger value="check">{t("agent-sync.tabs.check")}</TabsTrigger>
          </TabsList>

          <TabsContent value="global" className="space-y-4">
            <GlobalTab />
            <InstallPanel />
            <SchedulePanel />
          </TabsContent>

          <TabsContent value="project">
            <ProjectTab draft={projectDraft} onDraftChange={setProjectDraft} />
          </TabsContent>

          <TabsContent value="uninstall">
            <UninstallTab />
          </TabsContent>

          <TabsContent value="check">
            <CheckTab />
          </TabsContent>
        </Tabs>
      </div>
    </AppShell>
  );
}
