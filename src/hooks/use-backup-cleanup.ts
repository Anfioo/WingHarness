// State for the footer's cleanup menu: what the command removed, whether a
// backup task is running, and whether a restore-mode window is still waiting
// for its report.
//
// The button is rendered in both modes. In restore mode it stays disabled until
// the restore has finished — while a restore is pending or applying, the
// `.whbak` copies are the rollback material and must not be deleted.

import { useCallback, useEffect, useRef, useState } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { toast } from "sonner";
import {
  BACKUP_DONE_EVENT,
  BACKUP_FAILED_EVENT,
  BACKUP_PROGRESS_EVENT,
  backupCleanup,
  backupErrorKey,
  backupRestoreStatus,
  backupStatus,
  isBackupError,
  type BackupCleanupResult,
  type CleanupWhat,
} from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { BACKUP_HISTORY_CHANGED_EVENT } from "@/lib/backup-events";

export interface BackupCleanupState {
  busy: boolean;
  disabled: boolean;
  result: BackupCleanupResult | null;
  error: string | null;
  run: (what: CleanupWhat) => Promise<void>;
  dismiss: () => void;
}

export function useBackupCleanup(): BackupCleanupState {
  const { t } = useAppTranslation();
  const [busy, setBusy] = useState(false);
  // Start conservatively disabled until the first status read says otherwise:
  // an unknown task state must never expose rollback material for deletion.
  const [taskRunning, setTaskRunning] = useState(true);
  const [restorePending, setRestorePending] = useState(true);
  const [result, setResult] = useState<BackupCleanupResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const busyRef = useRef(busy);
  busyRef.current = busy;

  const refresh = useCallback(async () => {
    try {
      const [task, restore] = await Promise.all([backupStatus(), backupRestoreStatus()]);
      setTaskRunning(task.state === "running");
      setRestorePending(restore.restoreMode && restore.pendingPath !== null);
    } catch (failure) {
      console.error("Failed to read the backup task state:", failure);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // A finished restore may have removed the pending marker, which is what makes
  // the button available in restore mode; progress only tells us a task runs.
  useEffect(() => {
    let disposed = false;
    const stops: UnlistenFn[] = [];
    const track = (pending: Promise<UnlistenFn>) => {
      void pending.then((off) => {
        if (disposed) off();
        else stops.push(off);
      });
    };

    track(listen(BACKUP_PROGRESS_EVENT, () => setTaskRunning(true)));
    track(listen(BACKUP_DONE_EVENT, () => void refresh()));
    track(listen(BACKUP_FAILED_EVENT, () => void refresh()));

    return () => {
      disposed = true;
      for (const off of stops) off();
    };
  }, [refresh]);

  const run = useCallback(
    async (what: CleanupWhat) => {
      if (busyRef.current) return;
      setBusy(true);
      setError(null);
      setResult(null);
      try {
        const next = await backupCleanup({ what });
        setResult(next);
        if (next.failed.length > 0) {
          toast.error(t("backup.cleanup.failedCount", { count: next.failed.length }));
        } else {
          toast.success(t("backup.cleanup.deleted", { count: next.deleted.length }));
        }
        window.dispatchEvent(new Event(BACKUP_HISTORY_CHANGED_EVENT));
        await refresh();
      } catch (failure) {
        const key = isBackupError(failure) ? backupErrorKey(failure.code) : "backup.error.internal";
        setError(key);
        toast.error(t(key));
      } finally {
        setBusy(false);
      }
    },
    [t, refresh]
  );

  const dismiss = useCallback(() => {
    setResult(null);
    setError(null);
  }, []);

  return {
    busy,
    disabled: busy || taskRunning || restorePending,
    result,
    error,
    run,
    dismiss,
  };
}
