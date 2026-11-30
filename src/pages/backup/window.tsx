import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { TitleBar } from "@/components/title-bar";
import { WindowFrame } from "@/components/window-frame";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { backupRestoreStatus } from "@/commands";
import { BackupContent } from "./backup-content";

/**
 * The standalone backup window. It asks the backend whether this process is a
 * restore boot: the restore window is created before any page exists, so the
 * mode is read on mount rather than delivered as an event.
 */
export default function BackupWindow() {
  const { t } = useAppTranslation();
  const [restoreMode, setRestoreMode] = useState<boolean | null>(null);

  useEffect(() => {
    let alive = true;
    backupRestoreStatus()
      .then((status) => {
        if (alive) setRestoreMode(status.restoreMode);
      })
      .catch((error: unknown) => {
        console.error("Failed to read the backup restore status:", error);
        // Normal mode is the safe fallback: a restore can still be scheduled
        // from there, while the restore page needs a pending marker.
        if (alive) setRestoreMode(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  return (
    <WindowFrame
      titleBar={<TitleBar title={t("backup.title")} showPin />}
      contentClassName="flex flex-1 flex-col overflow-hidden"
    >
      {restoreMode === null ? (
        <div className="flex flex-1 items-center justify-center gap-2">
          <Loader2 className="text-muted-foreground size-5 animate-spin" />
          <span className="text-muted-foreground text-sm">{t("backup.loading")}</span>
        </div>
      ) : (
        <BackupContent restoreMode={restoreMode} />
      )}
    </WindowFrame>
  );
}
