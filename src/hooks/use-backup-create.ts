// State for the Back up tab: tier and plan, item selection, the password and
// output path, the running task's progress and the history.
//
// The create command waits for the whole archive, but its promise is only
// useful for the final result: progress travels on `backup:progress` and the
// task's end on `backup:done` / `backup:failed`, so a page that remounts
// mid-task can still show what is happening.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { toast } from "sonner";
import {
  BACKUP_DONE_EVENT,
  BACKUP_FAILED_EVENT,
  BACKUP_PROGRESS_EVENT,
  backupCancel,
  backupCreate,
  backupErrorKey,
  backupHistory,
  backupPlan,
  backupStatus,
  isBackupError,
  type BackupDonePayload,
  type BackupError,
  type BackupFailedPayload,
  type BackupHistoryEntry,
  type BackupPlan,
  type BackupTaskStatus,
  type BackupTier,
  type BackupWarning,
  type PlanItem,
  type Progress,
} from "@/commands";
import { collectBackupUiSettings } from "@/lib/backup-ui-settings";
import { BACKUP_HISTORY_CHANGED_EVENT } from "@/lib/backup-events";
import { useAppTranslation } from "@/hooks/use-app-translation";

/** The minimum the engine accepts; mirrored here for immediate feedback. */
export const BACKUP_MIN_PASSWORD_LENGTH = 12;

/** The item whose selection turns the local UI preferences into an archive file. */
const UI_SETTINGS_ITEM = "core.uiSettings";

/** Overall state of one create, as the page needs it. */
export interface BackupCreateState {
  tier: BackupTier;
  setTier: (tier: BackupTier) => void;
  plan: BackupPlan | null;
  planLoading: boolean;
  items: PlanItem[];
  warnings: BackupWarning[];
  selected: Set<string>;
  toggleItem: (id: string) => void;
  selectedItems: PlanItem[];
  selectedCount: number;
  selectedBytes: number;
  requiresSecretConfirm: boolean;
  password: string;
  setPassword: (value: string) => void;
  confirm: string;
  setConfirm: (value: string) => void;
  outputPath: string;
  setOutputPath: (value: string) => void;
  busy: boolean;
  cancelling: boolean;
  status: BackupTaskStatus | null;
  progress: Progress | null;
  history: BackupHistoryEntry[];
  historyLoading: boolean;
  historyError: boolean;
  error: string | BackupError | null;
  setError: (value: string | BackupError | null) => void;
  ready: boolean;
  start: (options?: { confirmSecrets?: boolean }) => Promise<BackupHistoryEntry | undefined>;
  cancel: () => Promise<void>;
  refreshHistory: () => Promise<void>;
}

export function useBackupCreate(): BackupCreateState {
  const { t } = useAppTranslation();
  const [tier, setTierState] = useState<BackupTier>("standard");
  const [plan, setPlan] = useState<BackupPlan | null>(null);
  const [planLoading, setPlanLoading] = useState(true);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [outputPath, setOutputPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [status, setStatus] = useState<BackupTaskStatus | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [history, setHistory] = useState<BackupHistoryEntry[]>([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState(false);
  const [error, setError] = useState<string | BackupError | null>(null);

  // The latest values for callbacks the event listeners hold onto.
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const tierRef = useRef(tier);
  tierRef.current = tier;

  const refreshHistory = useCallback(async () => {
    try {
      setHistory(await backupHistory());
      setHistoryError(false);
    } catch (failure) {
      console.error("Failed to load the backup history:", failure);
      setHistoryError(true);
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  // A page that mounts while a create is still running adopts its snapshot.
  useEffect(() => {
    let alive = true;
    backupStatus()
      .then((snapshot) => {
        if (!alive) return;
        setStatus(snapshot);
        if (snapshot.state === "running" && snapshot.task === "create") {
          setBusy(true);
          setProgress({
            task: "create",
            phase: snapshot.phase,
            itemId: snapshot.itemId,
            current: snapshot.current,
            total: snapshot.total,
            bytesDone: snapshot.bytesDone,
            bytesTotal: snapshot.bytesTotal,
          });
        }
      })
      .catch((failure: unknown) => {
        console.error("Failed to read the backup task status:", failure);
      });
    void refreshHistory();
    return () => {
      alive = false;
    };
  }, [refreshHistory]);

  // A cleanup in this window can delete history rows while the tab is mounted;
  // re-read instead of waiting for the next mount.
  useEffect(() => {
    const onChange = () => void refreshHistory();
    window.addEventListener(BACKUP_HISTORY_CHANGED_EVENT, onChange);
    return () => window.removeEventListener(BACKUP_HISTORY_CHANGED_EVENT, onChange);
  }, [refreshHistory]);

  // Each tier is a different item set, so the plan is re-read on every switch.
  // The selection resets to the plan's defaults; required items are forced.
  useEffect(() => {
    let alive = true;
    setPlanLoading(true);
    setError(null);
    backupPlan({ tier })
      .then((next) => {
        if (!alive) return;
        setPlan(next);
        const forced = next.items
          .filter((item) => item.selectable && (item.defaultSelected || item.required))
          .map((item) => item.id);
        setSelected(new Set(forced));
      })
      .catch((failure: unknown) => {
        if (!alive) return;
        setPlan(null);
        setSelected(new Set());
        setError(isBackupError(failure) ? failure : "backup.error.internal");
      })
      .finally(() => {
        if (alive) setPlanLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [tier]);

  // The engine reports a create on the shared event bus; only this task kind
  // is of interest here.
  useEffect(() => {
    let disposed = false;
    const stops: UnlistenFn[] = [];
    const track = (pending: Promise<UnlistenFn>) => {
      void pending.then((off) => {
        if (disposed) off();
        else stops.push(off);
      });
    };

    track(
      listen<Progress>(BACKUP_PROGRESS_EVENT, (event) => {
        if (event.payload.task !== "create") return;
        setProgress(event.payload);
      })
    );
    track(
      listen<BackupDonePayload>(BACKUP_DONE_EVENT, (event) => {
        if (event.payload.task !== "create") return;
        setBusy(false);
        setCancelling(false);
        void refreshHistory();
      })
    );
    track(
      listen<BackupFailedPayload>(BACKUP_FAILED_EVENT, (event) => {
        if (event.payload.task !== "create") return;
        setBusy(false);
        setCancelling(false);
        setError(event.payload.code === "cancelled" ? null : event.payload);
      })
    );

    return () => {
      disposed = true;
      for (const off of stops) off();
    };
  }, [refreshHistory]);

  const setTier = useCallback((next: BackupTier) => {
    if (busyRef.current || next === tierRef.current) return;
    setTierState(next);
  }, []);

  const toggleItem = useCallback((id: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const items = useMemo(() => plan?.items ?? [], [plan]);

  // Skip records carry no source and are never offered; a real item the scan
  // could not reach stays visible but disabled.
  const visibleItems = useMemo(
    () => items.filter((item) => item.source !== null && item.target !== null),
    [items]
  );

  const selectedItems = useMemo(
    () => visibleItems.filter((item) => item.selectable && selected.has(item.id)),
    [visibleItems, selected]
  );

  const selectedBytes = useMemo(
    () => selectedItems.reduce((sum, item) => sum + item.size, 0),
    [selectedItems]
  );

  const requiresSecretConfirm = useMemo(
    () => tier === "full" && selectedItems.some((item) => item.sensitivity === "secret"),
    [tier, selectedItems]
  );

  const ready =
    !busy &&
    !planLoading &&
    password.length >= BACKUP_MIN_PASSWORD_LENGTH &&
    confirm === password &&
    outputPath.trim().length > 0 &&
    selectedItems.length > 0;

  const start = useCallback(
    async (options?: { confirmSecrets?: boolean }) => {
      if (busyRef.current) return undefined;
      const confirmSecrets = options?.confirmSecrets ?? false;

      if (password.length < BACKUP_MIN_PASSWORD_LENGTH) {
        setError("backup.password.tooShort");
        return undefined;
      }
      if (confirm !== password) {
        setError("backup.password.mismatch");
        return undefined;
      }
      if (!outputPath.trim()) {
        setError("backup.error.invalid-input");
        return undefined;
      }
      if (selectedItems.length === 0) {
        setError("backup.plan.empty");
        return undefined;
      }
      if (requiresSecretConfirm && !confirmSecrets) {
        setError("backup.confirm.missing");
        return undefined;
      }

      setBusy(true);
      setCancelling(false);
      setError(null);
      setProgress(null);
      try {
        const entry = await backupCreate({
          path: outputPath.trim(),
          tier,
          selectedIds: selectedItems.map((item) => item.id),
          password,
          confirmSecrets,
          uiSettings: selected.has(UI_SETTINGS_ITEM) ? collectBackupUiSettings() : null,
        });
        setPassword("");
        setConfirm("");
        toast.success(t("backup.create.done"));
        await refreshHistory();
        return entry;
      } catch (failure) {
        if (isBackupError(failure) && failure.code === "cancelled") {
          setError(null);
        } else {
          const key = isBackupError(failure)
            ? backupErrorKey(failure.code)
            : "backup.error.internal";
          setError(isBackupError(failure) ? failure : key);
          toast.error(t(key));
        }
        return undefined;
      } finally {
        setBusy(false);
        setCancelling(false);
      }
    },
    [
      password,
      confirm,
      outputPath,
      selectedItems,
      requiresSecretConfirm,
      selected,
      tier,
      t,
      refreshHistory,
    ]
  );

  const cancel = useCallback(async () => {
    setCancelling(true);
    try {
      setStatus(await backupCancel());
    } catch (failure) {
      console.error("Failed to cancel the backup task:", failure);
      setCancelling(false);
    }
  }, []);

  return {
    tier,
    setTier,
    plan,
    planLoading,
    items: visibleItems,
    warnings: plan?.warnings ?? [],
    selected,
    toggleItem,
    selectedItems,
    selectedCount: selectedItems.length,
    selectedBytes,
    requiresSecretConfirm,
    password,
    setPassword,
    confirm,
    setConfirm,
    outputPath,
    setOutputPath,
    busy,
    cancelling,
    status,
    progress,
    history,
    historyLoading,
    historyError,
    error,
    setError,
    ready,
    start,
    cancel,
    refreshHistory,
  };
}
