import { useState } from "react";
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
 */
export function BackupContent({ restoreMode }: { restoreMode: boolean }) {
  const { t } = useAppTranslation();
  const [tab, setTab] = useState<BackupTab>("backup");

  if (restoreMode) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="min-h-0 flex-1 overflow-auto p-6">
          <BackupRestorePage />
        </div>
        <BackupCleanupButton />
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-border flex shrink-0 gap-1 border-b px-4 py-2">
        {TABS.map((id) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={cn(
              "rounded-md px-3 py-1.5 text-sm transition-colors",
              tab === id
                ? "bg-accent text-accent-foreground"
                : "text-muted-foreground hover:bg-accent/50"
            )}
          >
            {t(`backup.tabs.${id}`)}
          </button>
        ))}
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
