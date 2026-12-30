import { LockKeyhole, Pause, Play, Settings, TriangleAlert } from "lucide-react";
import { argusErrorKey } from "@/commands";
import { useFileLockDialog } from "@/components/task-manager/file-lock-dialog";
import { ServiceBadge } from "@/components/task-manager/service-badge";
import { Button } from "@/components/ui/button";
import { useDialogFocusRestore } from "@/hooks/use-dialog-focus-restore";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useTaskManager, type TaskManagerTab } from "@/hooks/use-task-manager";
import { openSettingsSection } from "@/lib/window";
import { cn } from "@/lib/utils";
import { ConnectionsTab } from "./tabs/connections";
import { HistoryTab } from "./tabs/history";
import { PerformanceTab } from "./tabs/performance";
import { ProcessesTab } from "./tabs/processes";
import { ServicesTab } from "./tabs/services";
import { StartupTab } from "./tabs/startup";

const TABS: TaskManagerTab[] = [
  "processes",
  "performance",
  "services",
  "startup",
  "connections",
  "history",
];

/**
 * The shared task manager surface: the tab row with the service badge and the
 * settings entry, and the six panels. Every panel stays mounted so a tab
 * switch keeps its state.
 */
export function TaskManagerApp() {
  const { t } = useAppTranslation();
  useDialogFocusRestore();
  const page = useTaskManager();
  const openTaskManagerSettings = () => {
    void openSettingsSection("taskManager");
  };
  const fileLock = useFileLockDialog(
    page.snapshot?.processes ?? [],
    page.revealProcess,
    page.killProcess,
    page.service,
    openTaskManagerSettings
  );
  const showsLiveSnapshot = page.activeTab === "processes" || page.activeTab === "performance";

  return (
    <div className="short:gap-2 @container relative flex min-h-0 w-full min-w-0 flex-1 flex-col gap-4">
      {fileLock.overlay}
      {fileLock.dialog}
      <div className="short:gap-y-1.5 flex shrink-0 flex-wrap items-center justify-between gap-3 border-b pb-1.5">
        <nav className="page-tabs bg-muted/70 flex max-w-full flex-wrap items-center gap-0.5 rounded-lg p-0.5">
          {TABS.map((tab) => {
            const active = page.activeTab === tab;
            return (
              <button
                key={tab}
                id={`task-manager-tab-${tab}`}
                type="button"
                aria-current={active ? "page" : undefined}
                aria-controls={`task-manager-panel-${tab}`}
                onClick={() => page.setActiveTab(tab)}
                className={cn(
                  "focus-visible:outline-foreground rounded-md px-3 py-1.5 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 @max-xl:px-2 @max-xl:text-xs",
                  active
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                {t(`taskManager.tabs.${tab}`)}
              </button>
            );
          })}
        </nav>
        <div className="flex flex-wrap items-center gap-2">
          {showsLiveSnapshot && (
            <Button
              variant="outline"
              size="sm"
              disabled={!page.snapshot && !page.paused}
              onClick={() => page.setPaused(!page.paused)}
            >
              {page.paused ? <Play data-icon="inline-start" /> : <Pause data-icon="inline-start" />}
              {t(page.paused ? "taskManager.actions.resume" : "taskManager.process.pause")}
            </Button>
          )}
          <Button variant="outline" size="sm" onClick={() => fileLock.open()}>
            <LockKeyhole className="size-4" />
            {t("taskManager.actions.fileLock")}
          </Button>
          <ServiceBadge service={page.service} onClick={openTaskManagerSettings} />
          <Button variant="outline" size="sm" onClick={openTaskManagerSettings}>
            <Settings className="size-4" />
            {t("taskManager.actions.settings")}
          </Button>
        </div>
      </div>

      {page.paused && showsLiveSnapshot && (
        <div
          role="status"
          className="border-border bg-muted/40 text-foreground flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs"
        >
          <span className="flex min-w-0 items-start gap-2">
            <Pause className="text-muted-foreground mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span className="min-w-0">
              <span className="font-medium">{t("taskManager.paused.title")}</span>{" "}
              <span className="text-muted-foreground">{t("taskManager.paused.body")}</span>
            </span>
          </span>
        </div>
      )}

      {page.error && (
        <div
          role="alert"
          className="border-destructive/40 bg-destructive/5 text-foreground flex items-start gap-2 rounded-lg border px-3 py-2 text-sm"
        >
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span className="min-w-0 break-words">{t(argusErrorKey(page.error.code))}</span>
        </div>
      )}

      <div className="min-h-0 flex-1">
        <div
          id="task-manager-panel-processes"
          role="region"
          aria-labelledby="task-manager-tab-processes"
          hidden={page.activeTab !== "processes"}
          className="h-full"
        >
          <ProcessesTab />
        </div>
        <div
          id="task-manager-panel-performance"
          role="region"
          aria-labelledby="task-manager-tab-performance"
          hidden={page.activeTab !== "performance"}
          className="h-full"
        >
          <PerformanceTab />
        </div>
        <div
          id="task-manager-panel-services"
          role="region"
          aria-labelledby="task-manager-tab-services"
          hidden={page.activeTab !== "services"}
          className="h-full"
        >
          <ServicesTab active={page.activeTab === "services"} />
        </div>
        <div
          id="task-manager-panel-startup"
          role="region"
          aria-labelledby="task-manager-tab-startup"
          hidden={page.activeTab !== "startup"}
          className="h-full"
        >
          <StartupTab />
        </div>
        <div
          id="task-manager-panel-connections"
          role="region"
          aria-labelledby="task-manager-tab-connections"
          hidden={page.activeTab !== "connections"}
          className="h-full"
        >
          <ConnectionsTab />
        </div>
        <div
          id="task-manager-panel-history"
          role="region"
          aria-labelledby="task-manager-tab-history"
          hidden={page.activeTab !== "history"}
          className="h-full"
        >
          <HistoryTab />
        </div>
      </div>
    </div>
  );
}
