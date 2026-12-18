import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { TitleBar } from "@/components/title-bar";
import { WindowFrame } from "@/components/window-frame";
import { useAppTranslation } from "@/hooks/use-app-translation";
import {
  BACKUP_DONE_EVENT,
  BACKUP_FAILED_EVENT,
  BACKUP_PROGRESS_EVENT,
  backupRestoreStatus,
  backupStatus,
  type BackupDonePayload,
  type BackupFailedPayload,
  type Progress,
} from "@/commands";
import { BackupContent } from "./backup-content";

/**
 * The standalone backup window. It asks the backend whether this process is a
 * restore boot: the restore window is created before any page exists, so the
 * mode is read on mount rather than delivered as an event.
 */
export default function BackupWindow() {
  const { t } = useAppTranslation();
  const [restoreMode, setRestoreMode] = useState<boolean | null>(null);
  const [taskBusy, setTaskBusy] = useState(false);
  const taskBusyRef = useRef(taskBusy);
  taskBusyRef.current = taskBusy;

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

  // A running create or apply has no life beyond this process: closing the
  // window mid-create loses its result, and closing it mid-apply kills the
  // replacement before it can finish or roll back.
  useEffect(() => {
    if (restoreMode === null) return;
    let disposed = false;
    const stops: (() => void)[] = [];
    const track = (pending: Promise<() => void>) => {
      void pending.then((off) => {
        if (disposed) off();
        else stops.push(off);
      });
    };

    backupStatus()
      .then((snapshot) => {
        if (!disposed) setTaskBusy(snapshot.state === "running");
      })
      .catch((error: unknown) => {
        console.error("Failed to read the backup task status:", error);
      });
    track(listen<Progress>(BACKUP_PROGRESS_EVENT, () => setTaskBusy(true)));
    track(listen<BackupDonePayload>(BACKUP_DONE_EVENT, () => setTaskBusy(false)));
    track(listen<BackupFailedPayload>(BACKUP_FAILED_EVENT, () => setTaskBusy(false)));
    track(
      getCurrentWindow().onCloseRequested((event) => {
        if (!taskBusyRef.current) return;
        event.preventDefault();
        toast.error(t("backup.common.busyClose"));
      })
    );

    return () => {
      disposed = true;
      for (const off of stops) off();
    };
  }, [restoreMode, t]);

  return (
    <WindowFrame
      titleBar={<TitleBar title={t("backup.title")} showPin closeOnEscape={false} />}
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
