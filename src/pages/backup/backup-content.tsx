import { useEffect, useState } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import {
  BACKUP_DONE_EVENT,
  BACKUP_FAILED_EVENT,
  BACKUP_PROGRESS_EVENT,
  backupStatus,
  type BackupDonePayload,
  type BackupFailedPayload,
  type Progress,
} from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";
import { BackupCleanupButton } from "@/components/backup/maintenance/cleanup-button";
import { BackupCreatePage } from "./create/create-page";
import { BackupProjectPage } from "./project/project-page";
import { BackupRestorePage } from "./restore/restore-page";

type BackupTab = "backup" | "restore" | "project";

const TABS: BackupTab[] = ["backup", "restore", "project"];

/**
 * The window body. In normal mode it switches between the three tabs and only
 * mounts the active one, so a page's event listeners exist only while it is
 * visible. In restore mode there is one page and no switch: the app booted
 * with a pending archive and nothing else may run.
 *
 * A running create freezes the tab strip: switching away would unmount the
 * create page, so the shell itself watches the task bus to keep the page — and
 * its completion event — alive.
 */
export function BackupContent({ restoreMode }: { restoreMode: boolean }) {
  const { t } = useAppTranslation();
  const [tab, setTab] = useState<BackupTab>("backup");
  const [createBusy, setCreateBusy] = useState(false);

  useEffect(() => {
    if (restoreMode) return;
    let disposed = false;
    const stops: UnlistenFn[] = [];
    const track = (pending: Promise<UnlistenFn>) => {
      void pending.then((off) => {
        if (disposed) off();
        else stops.push(off);
      });
    };
    const setBusy = (busy: boolean) => {
      if (!disposed) setCreateBusy(busy);
    };

    // A window that opens (or reloads) mid-create adopts the running task.
    backupStatus()
      .then((snapshot) => setBusy(snapshot.state === "running" && snapshot.task === "create"))
      .catch((failure: unknown) => {
        console.error("Failed to read the backup task status:", failure);
      });

    track(
      listen<Progress>(BACKUP_PROGRESS_EVENT, (event) => {
        if (event.payload.task === "create") setBusy(true);
      })
    );
    track(
      listen<BackupDonePayload>(BACKUP_DONE_EVENT, (event) => {
        if (event.payload.task === "create") setBusy(false);
      })
    );
    track(
      listen<BackupFailedPayload>(BACKUP_FAILED_EVENT, (event) => {
        if (event.payload.task === "create") setBusy(false);
      })
    );

    return () => {
      disposed = true;
      for (const off of stops) off();
    };
  }, [restoreMode]);

  if (restoreMode) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="min-h-0 flex-1 overflow-auto p-6">
          <BackupRestorePage restoreMode />
        </div>
        <BackupCleanupButton />
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-border flex shrink-0 flex-wrap items-center gap-x-1 gap-y-1 border-b px-4">
        {TABS.map((id) => (
          <button
            key={id}
            type="button"
            aria-pressed={tab === id}
            aria-describedby={createBusy ? "backup-tabs-busy" : undefined}
            disabled={createBusy}
            onClick={() => setTab(id)}
            className={cn(
              "border-b-2 border-transparent px-3 py-2 text-sm transition-colors",
              "focus-visible:outline-foreground focus-visible:outline-2 focus-visible:outline-offset-2",
              "disabled:cursor-not-allowed disabled:opacity-60",
              tab === id
                ? "border-primary text-foreground font-medium"
                : "text-muted-foreground hover:bg-accent/50 hover:text-foreground"
            )}
          >
            {t(`backup.tabs.${id}`)}
          </button>
        ))}
        {createBusy && (
          <span id="backup-tabs-busy" className="text-muted-foreground text-xs">
            {t("backup.common.busyHint")}
          </span>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-6">
        {tab === "backup" && <BackupCreatePage />}
        {tab === "restore" && <BackupRestorePage />}
        {tab === "project" && <BackupProjectPage />}
      </div>
      <BackupCleanupButton />
    </div>
  );
}
