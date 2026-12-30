// State for the Project tab: the project root, its plan, the password and the
// destination, and the running task's progress.
//
// Project backups reuse the create command and its events, but the plan is
// always scoped to one project: `projectRoot` switches the catalog to the
// single `.wh/db` item, so the page re-reads the plan whenever the root changes
// and never shows the app-wide item list.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { toast } from "sonner";
import {
  BACKUP_DONE_EVENT,
  BACKUP_FAILED_EVENT,
  BACKUP_PROGRESS_EVENT,
  backupCancel,
  backupCreate,
  backupErrorKey,
  backupPlan,
  backupStatus,
  isBackupError,
  projectRecentList,
  type BackupDonePayload,
  type BackupError,
  type BackupFailedPayload,
  type BackupPlan,
  type BackupTaskStatus,
  type PlanItem,
  type Progress,
  type ProjectEntry,
} from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";

/** The minimum the engine accepts; mirrored here for immediate feedback. */
export const PROJECT_MIN_PASSWORD_LENGTH = 12;

/** The one item a project archive holds. */
export const PROJECT_DB_ITEM = "project.db";

/** Overall state of one project backup, as the page needs it. */
export interface BackupProjectState {
  roots: ProjectEntry[];
  rootsLoading: boolean;
  root: string;
  setRoot: (root: string) => void;
  chooseFolder: () => Promise<void>;
  plan: BackupPlan | null;
  planLoading: boolean;
  item: PlanItem | null;
  hasWorkspace: boolean;
  warnings: BackupPlan["warnings"];
  selected: Set<string>;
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
  error: string | BackupError | null;
  setError: (value: string | BackupError | null) => void;
  ready: boolean;
  start: () => Promise<void>;
  cancel: () => Promise<void>;
}

/** A recent project entry made from a folder the user picked in this page. */
function folderEntry(path: string): ProjectEntry {
  const trimmed = path.replace(/[\\/]+$/, "");
  const parts = trimmed.split(/[\\/]/);
  return { path, name: parts[parts.length - 1] || trimmed, openedAt: Date.now() };
}

export function useBackupProject(): BackupProjectState {
  const { t } = useAppTranslation();
  const [roots, setRoots] = useState<ProjectEntry[]>([]);
  const [rootsLoading, setRootsLoading] = useState(true);
  const [root, setRootState] = useState("");
  const [plan, setPlan] = useState<BackupPlan | null>(null);
  const [planLoading, setPlanLoading] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [outputPath, setOutputPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [status, setStatus] = useState<BackupTaskStatus | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [error, setError] = useState<string | BackupError | null>(null);

  // The latest busy value for the folder picker, which does not re-create its
  // callback on every render.
  const busyRef = useRef(busy);
  busyRef.current = busy;

  // The recent list is the backend's, not localStorage. The newest entry is
  // selected so the tab is usable at once; choosing another root is still one
  // click away, and nothing is written back to `projects.json`.
  useEffect(() => {
    let alive = true;
    projectRecentList()
      .then((list) => {
        if (!alive) return;
        setRoots(list);
        setRootState((current) => current || list[0]?.path || "");
      })
      .catch((failure: unknown) => {
        console.error("Failed to load recent projects:", failure);
      })
      .finally(() => {
        if (alive) setRootsLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const setRoot = useCallback((next: string) => {
    if (busyRef.current || next === "") return;
    setRootState(next);
  }, []);

  const chooseFolder = useCallback(async () => {
    if (busyRef.current) return;
    try {
      const picked = await open({ directory: true, multiple: false });
      if (typeof picked !== "string") return;
      const entry = folderEntry(picked);
      setRoots((current) =>
        current.some((candidate) => candidate.path === entry.path) ? current : [entry, ...current]
      );
      setRootState(entry.path);
    } catch (failure) {
      console.error("Failed to choose a project folder:", failure);
    }
  }, []);

  // A project plan is always one item; when `.wh/db` is missing the item is
  // still listed but not selectable, which is what the empty state reads.
  useEffect(() => {
    setSelected(new Set());
    setOutputPath("");
    setError(null);
    if (!root) {
      setPlan(null);
      setPlanLoading(false);
      return;
    }

    let alive = true;
    setPlan(null);
    setPlanLoading(true);
    backupPlan({ tier: "standard", projectRoot: root })
      .then((next) => {
        if (!alive) return;
        setPlan(next);
        const forced = next.items
          .filter((item) => item.selectable && (item.required || item.defaultSelected))
          .map((item) => item.id);
        setSelected(new Set(forced));
      })
      .catch((failure: unknown) => {
        if (!alive) return;
        setError(isBackupError(failure) ? failure : "backup.error.internal");
      })
      .finally(() => {
        if (alive) setPlanLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [root]);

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
    return () => {
      alive = false;
    };
  }, []);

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
        setBusy(true);
        setProgress(event.payload);
      })
    );
    track(
      listen<BackupDonePayload>(BACKUP_DONE_EVENT, (event) => {
        if (event.payload.task !== "create") return;
        setBusy(false);
        setCancelling(false);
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
  }, []);

  const item = useMemo(
    () => plan?.items.find((candidate) => candidate.id === PROJECT_DB_ITEM) ?? null,
    [plan]
  );
  const hasWorkspace = item?.selectable === true;
  const warnings = useMemo(() => plan?.warnings ?? [], [plan]);

  const ready =
    !busy &&
    !planLoading &&
    hasWorkspace &&
    password.length >= PROJECT_MIN_PASSWORD_LENGTH &&
    confirm === password &&
    outputPath.trim().length > 0 &&
    selected.size > 0;

  const start = useCallback(async () => {
    if (busyRef.current || !root) return;

    if (password.length < PROJECT_MIN_PASSWORD_LENGTH) {
      setError("backup.password.tooShort");
      return;
    }
    if (confirm !== password) {
      setError("backup.password.mismatch");
      return;
    }
    if (!outputPath.trim()) {
      setError("backup.error.invalid-input");
      return;
    }
    if (selected.size === 0) {
      setError("backup.plan.empty");
      return;
    }

    setBusy(true);
    setCancelling(false);
    setError(null);
    setProgress(null);
    try {
      await backupCreate({
        path: outputPath.trim(),
        tier: "standard",
        selectedIds: Array.from(selected),
        password,
        confirmSecrets: false,
        projectRoot: root,
      });
      setPassword("");
      setConfirm("");
      toast.success(t("backup.create.done"));
    } catch (failure) {
      if (isBackupError(failure) && failure.code === "cancelled") {
        setError(null);
      } else {
        const key = isBackupError(failure) ? backupErrorKey(failure.code) : "backup.error.internal";
        setError(isBackupError(failure) ? failure : key);
        toast.error(t(key));
      }
    } finally {
      setBusy(false);
      setCancelling(false);
    }
  }, [root, password, confirm, outputPath, selected, t]);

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
    roots,
    rootsLoading,
    root,
    setRoot,
    chooseFolder,
    plan,
    planLoading,
    item,
    hasWorkspace,
    warnings,
    selected,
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
    error,
    setError,
    ready,
    start,
    cancel,
  };
}
