import { useCallback, useEffect, useState } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { open as pickFile } from "@tauri-apps/plugin-dialog";
import { relaunch } from "@tauri-apps/plugin-process";
import {
  BACKUP_DONE_EVENT,
  BACKUP_FAILED_EVENT,
  BACKUP_PROGRESS_EVENT,
  backupApply,
  backupCancel,
  backupCancelRestore,
  backupPreflight,
  backupRestoreStatus,
  backupScheduleRestore,
  backupStatus,
  backupVerify,
  isBackupError,
  type BackupDonePayload,
  type BackupError,
  type BackupFailedPayload,
  type BackupPreflightReport,
  type BackupRestoreReport,
  type BackupRestoreStatus,
  type BackupTaskStatus,
  type HeaderInfo,
  type Progress,
} from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";

/** Where the restore-mode wizard currently is. */
export type RestorePhase = "idle" | "password" | "preflight" | "confirm" | "applying" | "report";

export interface BackupRestoreController {
  /** The backend's view: restore mode, pending archive and the cancel flag. */
  status: BackupRestoreStatus | null;
  loading: boolean;
  restoreMode: boolean;
  phase: RestorePhase;
  /** The archive the user picked in normal mode, or the pending one. */
  packagePath: string | null;
  /** Header of the picked archive; available without the password. */
  header: HeaderInfo | null;
  password: string;
  setPassword: (value: string) => void;
  preflight: BackupPreflightReport | null;
  report: BackupRestoreReport | null;
  selectedIds: string[];
  toggleSelected: (id: string) => void;
  busy: boolean;
  cancelling: boolean;
  error: BackupError | null;
  dismissError: () => void;
  progress: Progress | null;
  pickPackage: () => Promise<void>;
  /** Restore mode: derive the key and dry-run the archive. */
  verifyPassword: () => Promise<void>;
  /** Normal mode: write the pending marker, then restart. */
  schedule: () => Promise<void>;
  /** Normal mode: drop a scheduled restore without restarting. */
  cancelScheduled: () => Promise<void>;
  /** Restore mode: replace the selected items. */
  apply: () => Promise<void>;
  /** Restore mode: ask the running apply to roll back at its next boundary. */
  cancelApply: () => Promise<void>;
  /** Restore mode: drop the pending archive and start normally. */
  cancelRestore: () => Promise<void>;
  restart: () => void;
}

function asBackupError(failure: unknown): BackupError {
  if (isBackupError(failure)) return failure;
  return {
    code: "internal",
    message: failure instanceof Error ? failure.message : String(failure),
  };
}

function progressOf(task: BackupTaskStatus): Progress {
  return {
    task: "restore",
    phase: task.phase,
    itemId: task.itemId,
    current: task.current,
    total: task.total,
    bytesDone: task.bytesDone,
    bytesTotal: task.bytesTotal,
  };
}

function initialSelection(report: BackupPreflightReport): string[] {
  return report.items
    .filter((item) => item.action !== "skip" && (item.required || item.selectedByDefault))
    .map((item) => item.id);
}

/**
 * The restore flows' state machine.
 *
 * Normal mode picks an archive, reads its header without the password and
 * schedules the pre-init restore. Restore mode runs password → preflight →
 * confirm → apply → report and never calls the create commands. The password
 * lives only in this hook's state: it is cleared on success and is never
 * written to storage.
 */
export function useBackupRestore(restoreModeHint = false): BackupRestoreController {
  const { t } = useAppTranslation();
  const [status, setStatus] = useState<BackupRestoreStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [phase, setPhase] = useState<RestorePhase>("idle");
  const [packagePath, setPackagePath] = useState<string | null>(null);
  const [header, setHeader] = useState<HeaderInfo | null>(null);
  const [password, setPassword] = useState("");
  const [preflight, setPreflight] = useState<BackupPreflightReport | null>(null);
  const [report, setReport] = useState<BackupRestoreReport | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<BackupError | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);

  useEffect(() => {
    let alive = true;

    const load = async () => {
      try {
        const current = await backupRestoreStatus();
        if (!alive) return;
        setStatus(current);
        setPackagePath(current.packagePath);
        setPhase(current.restoreMode && current.packagePath ? "password" : "idle");

        // A remount in the middle of an apply keeps showing its progress; the
        // done/failed events still deliver the outcome.
        if (current.restoreMode) {
          const task = await backupStatus();
          if (alive && task.state === "running" && task.task === "restore") {
            setPhase("applying");
            setProgress(progressOf(task));
          }
        }
      } catch (failure) {
        if (alive) setError(asBackupError(failure));
      } finally {
        if (alive) setLoading(false);
      }
    };

    void load();
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    let disposed = false;
    const unlisteners: UnlistenFn[] = [];

    const register = async (attach: () => Promise<UnlistenFn>) => {
      try {
        const unlisten = await attach();
        if (disposed) unlisten();
        else unlisteners.push(unlisten);
      } catch (failure) {
        console.error("Failed to listen for a backup event:", failure);
      }
    };

    void register(() =>
      listen<Progress>(BACKUP_PROGRESS_EVENT, (event) => {
        if (event.payload.task !== "restore") return;
        setProgress(event.payload);
        setPhase((current) => (current === "report" ? current : "applying"));
      })
    );
    void register(() =>
      listen<BackupDonePayload>(BACKUP_DONE_EVENT, (event) => {
        if (event.payload.task !== "restore" || !event.payload.report) return;
        setReport(event.payload.report);
        setPhase("report");
        setBusy(false);
        setCancelling(false);
        setPassword("");
      })
    );
    void register(() =>
      listen<BackupFailedPayload>(BACKUP_FAILED_EVENT, (event) => {
        if (event.payload.task !== "restore") return;
        setError({
          code: event.payload.code,
          message: event.payload.message,
          detail: event.payload.detail ?? null,
        });
        setBusy(false);
        setCancelling(false);
        setPhase((current) => (current === "applying" ? "confirm" : current));
      })
    );

    return () => {
      disposed = true;
      for (const unlisten of unlisteners) unlisten();
    };
  }, []);

  const dismissError = useCallback(() => setError(null), []);

  const toggleSelected = useCallback((id: string) => {
    setSelectedIds((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id]
    );
  }, []);

  const pickPackage = useCallback(async () => {
    setError(null);
    try {
      const picked = await pickFile({
        multiple: false,
        directory: false,
        filters: [{ name: t("backup.title"), extensions: ["whz"] }],
      });
      if (typeof picked !== "string") return;

      setPackagePath(picked);
      setHeader(null);
      setBusy(true);
      try {
        const result = await backupVerify({ path: picked });
        setHeader(result.header);
      } catch (failure) {
        // A header that cannot be read leaves nothing to schedule; go back to
        // the picker so the error banner is not sitting under a spinner.
        setPackagePath(null);
        throw failure;
      } finally {
        setBusy(false);
      }
    } catch (failure) {
      setError(asBackupError(failure));
      setBusy(false);
    }
  }, [t]);

  const verifyPassword = useCallback(async () => {
    if (!packagePath || password.length === 0) return;

    setBusy(true);
    setError(null);
    setPhase("preflight");
    try {
      const result = await backupPreflight({ path: packagePath, password });
      setPreflight(result);
      setSelectedIds(initialSelection(result));
      setPhase("confirm");
    } catch (failure) {
      setError(asBackupError(failure));
      setPhase("password");
    } finally {
      setBusy(false);
    }
  }, [packagePath, password]);

  const schedule = useCallback(async () => {
    if (!packagePath) return;

    setBusy(true);
    setError(null);
    try {
      const result = await backupScheduleRestore(packagePath);
      setStatus((current) =>
        current ? { ...current, pendingPath: result.pendingPath, packagePath } : current
      );
      await relaunch();
    } catch (failure) {
      setError(asBackupError(failure));
      setBusy(false);
    }
  }, [packagePath]);

  const cancelScheduled = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const current = await backupCancelRestore();
      setStatus(current);
      if (!current.pendingPath) {
        setPackagePath(null);
        setHeader(null);
      }
    } catch (failure) {
      setError(asBackupError(failure));
    } finally {
      setBusy(false);
    }
  }, []);

  const apply = useCallback(async () => {
    if (!packagePath || password.length === 0 || selectedIds.length === 0) return;

    setBusy(true);
    setError(null);
    setCancelling(false);
    setPhase("applying");
    try {
      const result = await backupApply({ path: packagePath, password, selectedIds });
      setReport(result);
      setPhase("report");
      setPassword("");
    } catch (failure) {
      setError(asBackupError(failure));
      setPhase("confirm");
    } finally {
      setBusy(false);
      setCancelling(false);
    }
  }, [packagePath, password, selectedIds]);

  const cancelApply = useCallback(async () => {
    setCancelling(true);
    try {
      await backupCancel();
    } catch (failure) {
      setError(asBackupError(failure));
      setCancelling(false);
    }
  }, []);

  const cancelRestore = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      await backupCancelRestore();
      await relaunch();
    } catch (failure) {
      setError(asBackupError(failure));
      setBusy(false);
    }
  }, []);

  const restart = useCallback(() => {
    void relaunch();
  }, []);

  return {
    status,
    loading,
    restoreMode: status?.restoreMode ?? restoreModeHint,
    phase,
    packagePath,
    header,
    password,
    setPassword,
    preflight,
    report,
    selectedIds,
    toggleSelected,
    busy,
    cancelling,
    error,
    dismissError,
    progress,
    pickPackage,
    verifyPassword,
    schedule,
    cancelScheduled,
    apply,
    cancelApply,
    cancelRestore,
    restart,
  };
}
