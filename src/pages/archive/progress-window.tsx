// The standalone archive progress window: one window per double-clicked
// archive, opened by the backend with `?task=<id>&prompt=<0|1>`. It subscribes
// to `archive:task` for its own task and keeps the two quick toggles and the
// miscellaneous settings in `<data dir>/archive/settings.json`.

import { listen } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { open as pickDirectory } from "@tauri-apps/plugin-dialog";
import {
  Ban,
  Check,
  CircleAlert,
  Clock,
  FileArchive,
  FolderOpen,
  FolderOutput,
  FolderSearch,
  LoaderCircle,
  Pin,
  Settings2,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  archiveErrorKey,
  archiveSettingsGet,
  archiveSettingsSet,
  archiveTaskCancel,
  archiveTaskSetDestination,
  archiveTaskSetPassword,
  archiveTaskStart,
  archiveTasksSnapshot,
  openPath,
  revealPath,
  type ArchiveSettings,
  type ArchiveTaskStatus,
  type ArchiveTaskView,
} from "@/commands";
import { TitleBar } from "@/components/title-bar";
import { WindowFrame } from "@/components/window-frame";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";

const STATUS_ICON: Record<ArchiveTaskStatus, typeof Clock> = {
  pending: Clock,
  running: LoaderCircle,
  succeeded: Check,
  failed: CircleAlert,
  cancelled: Ban,
};

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, Math.round(value)));
}

function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return [hours, minutes, seconds].map((part) => String(part).padStart(2, "0")).join(":");
}

export default function ArchiveProgressWindow() {
  const { t } = useAppTranslation();
  const params = new URLSearchParams(window.location.search);
  const taskId = params.get("task") ?? "";
  const prompt = params.get("prompt") === "1";

  const [task, setTask] = useState<ArchiveTaskView | null>(null);
  const [settings, setSettings] = useState<ArchiveSettings | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [notFound, setNotFound] = useState(false);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const taskRef = useRef<ArchiveTaskView | null>(null);
  taskRef.current = task;
  const settingsRef = useRef<ArchiveSettings | null>(null);
  settingsRef.current = settings;
  const promptedRef = useRef(false);
  const completedRef = useRef(false);
  const closeTimerRef = useRef<number | null>(null);

  const destroyWindow = useCallback(() => {
    void getCurrentWebviewWindow().destroy();
  }, []);

  const requestClose = useCallback(async () => {
    const latest = taskRef.current;
    if (latest && (latest.status === "running" || latest.status === "pending")) {
      try {
        await archiveTaskCancel(latest.id);
      } catch (error) {
        setActionError(t(archiveErrorKey(error)));
      }
    }
    destroyWindow();
  }, [destroyWindow, t]);

  const closeRef = useRef(requestClose);
  closeRef.current = requestClose;

  useEffect(() => {
    if (!taskId) {
      setNotFound(true);
      setLoaded(true);
      return;
    }
    let alive = true;
    let unlisten: (() => void) | null = null;

    void (async () => {
      try {
        const off = await listen<ArchiveTaskView>("archive:task", ({ payload }) => {
          if (payload.id !== taskId) return;
          setTask(payload);
        });
        if (alive) unlisten = off;
        else off();
      } catch (error) {
        if (alive) setActionError(t(archiveErrorKey(error)));
      }
      try {
        const [snapshot, nextSettings] = await Promise.all([
          archiveTasksSnapshot(),
          archiveSettingsGet(),
        ]);
        if (!alive) return;
        setSettings(nextSettings);
        const found = snapshot.find((candidate) => candidate.id === taskId) ?? null;
        setTask(found);
        setNotFound(found === null);
      } catch (error) {
        if (alive) setActionError(t(archiveErrorKey(error)));
      } finally {
        if (alive) setLoaded(true);
      }
    })();

    const timer = window.setInterval(() => setNow(Date.now()), 250);
    const closeRequested = getCurrentWebviewWindow().onCloseRequested((event) => {
      event.preventDefault();
      void closeRef.current();
    });

    return () => {
      alive = false;
      unlisten?.();
      window.clearInterval(timer);
      void closeRequested.then((off) => off());
      if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
    };
  }, [taskId, t]);

  const patchSettings = useCallback(
    async (patch: Partial<ArchiveSettings>) => {
      try {
        const current = await archiveSettingsGet();
        const next = await archiveSettingsSet({ ...current, ...patch });
        setSettings(next);
        setActionError(null);
      } catch (error) {
        setActionError(t(archiveErrorKey(error)));
      }
    },
    [t]
  );

  // The extract-to launch asks for its folder here instead of in the page.
  useEffect(() => {
    if (!loaded || !prompt || promptedRef.current) return;
    const current = taskRef.current;
    if (!current || current.status !== "pending") return;
    promptedRef.current = true;

    void (async () => {
      let chosen: string | null = null;
      try {
        const picked = await pickDirectory({ directory: true, defaultPath: current.destination });
        chosen = typeof picked === "string" ? picked : null;
      } catch (error) {
        setActionError(t(archiveErrorKey(error)));
        return;
      }
      if (!chosen) return;
      try {
        const updated = await archiveTaskSetDestination(current.id, chosen);
        setTask(updated);
        const latest = await archiveSettingsGet();
        const saved = await archiveSettingsSet({ ...latest, extractToDirectory: chosen });
        setSettings(saved);
        await archiveTaskStart([current.id]);
      } catch (error) {
        setActionError(t(archiveErrorKey(error)));
      }
    })();
  }, [loaded, prompt, t]);

  // A finished task opens the destination and closes the window as configured.
  useEffect(() => {
    if (!task || !settings || task.status !== "succeeded" || completedRef.current) return;
    completedRef.current = true;
    if (settings.openAfterExtract) {
      void openPath(task.destination).catch(() => {});
    }
    if (!settings.keepWindowOpen) {
      closeTimerRef.current = window.setTimeout(destroyWindow, 600);
    }
  }, [task, settings, destroyWindow]);

  const startTask = async () => {
    const current = taskRef.current;
    if (!current || busy) return;
    setBusy(true);
    try {
      await archiveTaskStart([current.id]);
      setActionError(null);
    } catch (error) {
      setActionError(t(archiveErrorKey(error)));
    } finally {
      setBusy(false);
    }
  };

  const unlock = async () => {
    const current = taskRef.current;
    if (!current || busy) return;
    setBusy(true);
    try {
      await archiveTaskSetPassword(current.id, password);
      await archiveTaskStart([current.id]);
      setPassword("");
      setActionError(null);
    } catch (error) {
      setActionError(t(archiveErrorKey(error)));
    } finally {
      setBusy(false);
    }
  };

  const openArchiveLocation = () => {
    const source = task?.inputs[0];
    if (!source) return;
    void revealPath(source).catch((error: unknown) => setActionError(t(archiveErrorKey(error))));
  };

  const openDestination = () => {
    if (!task) return;
    setActionError(null);
    void openPath(task.destination).catch((error: unknown) =>
      setActionError(t(archiveErrorKey(error)))
    );
  };

  const minimize = () => {
    const appWindow = getCurrentWebviewWindow();
    if (settingsRef.current?.minimizeToTray) {
      void appWindow.hide();
    } else {
      void appWindow.minimize();
    }
  };

  const title = task
    ? t(
        task.kind === "extract" ? "archive.progress.extractTitle" : "archive.progress.compressTitle"
      )
    : t("archive.progress.extractTitle");

  const status = task?.status ?? "pending";
  const statusTone =
    status === "succeeded"
      ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
      : status === "failed"
        ? "bg-destructive/15 text-destructive"
        : status === "cancelled"
          ? "bg-muted text-muted-foreground"
          : "bg-primary/10 text-primary";
  const totalTone =
    status === "succeeded"
      ? "bg-gradient-to-r from-emerald-500 to-green-500"
      : status === "failed"
        ? "bg-gradient-to-r from-rose-500 to-red-500"
        : status === "cancelled"
          ? "bg-gradient-to-r from-slate-400 to-zinc-400"
          : "bg-gradient-to-r from-blue-500 via-sky-500 to-cyan-500";
  const currentTone =
    status === "succeeded" || status === "failed" || status === "cancelled"
      ? totalTone
      : "bg-gradient-to-r from-emerald-500 to-green-600";
  const StatusIcon = STATUS_ICON[status];
  const percent = clampPercent(task?.progress ?? 0);
  const currentPercent = clampPercent(task?.currentProgress ?? 0);
  const started = task?.startedAtMs ?? task?.createdAtMs ?? null;
  const end = task?.finishedAtMs ?? now;
  const elapsedMs = status === "pending" || started === null ? 0 : Math.max(0, end - started);
  const remainingMs =
    status === "running" && percent > 0 && percent < 100
      ? (elapsedMs * (100 - percent)) / percent
      : 0;
  const elapsedText = formatDuration(elapsedMs);
  const totalText = formatDuration(elapsedMs + remainingMs);
  const timeText = `${elapsedText} / ${totalText}`;

  const percentText =
    status === "pending"
      ? t("archive.progress.pending")
      : status === "running"
        ? t("archive.progress.running")
        : status === "succeeded"
          ? t("archive.progress.succeeded")
          : status === "cancelled"
            ? t("archive.progress.cancelled")
            : t("archive.progress.failed");

  const canStart = status === "pending" && !task?.needsPassword;
  const passwordNeeded =
    task !== null &&
    (task.needsPassword ||
      task.errorCode === "password-required" ||
      task.errorCode === "wrong-password");
  const errorLabel = task?.errorCode
    ? t(`archive.errors.${task.errorCode}`)
    : task?.errorMessage
      ? task.errorMessage
      : null;

  return (
    <WindowFrame
      titleBar={
        <TitleBar title={title} showPin={false} showMaximize={false} onMinimize={minimize} />
      }
      contentClassName="flex min-h-0 flex-1 flex-col"
    >
      {!loaded ? (
        <div className="flex flex-1 items-center justify-center">
          <LoaderCircle className="text-muted-foreground size-5 animate-spin" />
        </div>
      ) : notFound || !task ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
          <CircleAlert className="text-destructive size-6" />
          <p className="text-sm">{t("archive.progress.taskNotFound")}</p>
          <Button size="sm" onClick={destroyWindow}>
            {t("archive.progress.close")}
          </Button>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-3.5 p-5">
          <div className="flex min-w-0 items-center justify-between gap-3">
            <span
              className="text-foreground min-w-0 truncate text-sm font-medium"
              title={task.label}
            >
              {task.label}
            </span>
            <span
              className={cn(
                "inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium",
                statusTone
              )}
            >
              <StatusIcon
                className={cn("size-3.5", status === "running" && "motion-safe:animate-spin")}
              />
              {percentText}
            </span>
          </div>

          <div className="bg-card border-border space-y-3 rounded-xl border p-4 shadow-sm">
            <ProgressRow
              percent={percent}
              label={t("archive.progress.total")}
              time={timeText}
              tone={totalTone}
              ariaLabel={t("archive.progress.total")}
            />
            <ProgressRow
              percent={currentPercent}
              label={t("archive.progress.current")}
              time={timeText}
              tone={currentTone}
              ariaLabel={t("archive.progress.current")}
            />
          </div>

          <div className="bg-muted/40 border-border flex min-w-0 items-center gap-2 rounded-lg border px-3 py-2 text-sm">
            <FileArchive className="text-muted-foreground size-4 shrink-0" aria-hidden="true" />
            <span
              className="text-foreground min-w-0 truncate font-mono text-xs"
              title={task.currentFile ?? task.label}
            >
              {task.currentFile ?? task.label}
            </span>
          </div>

          {passwordNeeded ? (
            <div className="border-border bg-card rounded-xl border p-4 text-center text-sm">
              <p className="mb-2">{t("archive.tasks.needsPassword")}</p>
              <div className="mx-auto flex w-full max-w-xs items-center gap-2">
                <Input
                  type="password"
                  value={password}
                  placeholder={t("archive.tasks.password")}
                  onChange={(event) => setPassword(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") void unlock();
                  }}
                />
                <Button
                  size="sm"
                  disabled={busy || password.length === 0}
                  onClick={() => void unlock()}
                >
                  {t("archive.tasks.unlock")}
                </Button>
              </div>
            </div>
          ) : status === "failed" ? (
            <div
              className="border-border bg-card flex flex-1 flex-col items-center justify-center gap-2 rounded-xl border p-4 text-center text-sm"
              role="status"
            >
              <CircleAlert className="text-destructive size-6" />
              <span className="font-medium">{percentText}</span>
              {errorLabel && <p className="text-muted-foreground break-words">{errorLabel}</p>}
            </div>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-2">
              {canStart && (
                <Button size="sm" disabled={busy} onClick={() => void startTask()}>
                  {t("archive.progress.start")}
                </Button>
              )}
            </div>
          )}
          {actionError && <p className="text-destructive text-xs">{actionError}</p>}

          <div className="border-border flex items-center justify-between gap-2 border-t pt-3">
            <div className="flex items-center gap-1">
              <IconToggle
                label={t("archive.progress.openArchiveLocation")}
                pressed={false}
                onClick={openArchiveLocation}
                disabled={!task.inputs[0]}
              >
                <FolderSearch className="size-4" />
              </IconToggle>
              <IconToggle
                label={t("archive.progress.openDestination")}
                pressed={false}
                onClick={openDestination}
              >
                <FolderOpen className="size-4" />
              </IconToggle>
              <IconToggle
                label={t("archive.progress.openAfterExtract")}
                pressed={settings?.openAfterExtract ?? false}
                onClick={() =>
                  void patchSettings({ openAfterExtract: !(settings?.openAfterExtract ?? false) })
                }
              >
                <FolderOutput className="size-4" />
              </IconToggle>
              <IconToggle
                label={t("archive.progress.keepWindowOpen")}
                pressed={settings?.keepWindowOpen ?? false}
                onClick={() =>
                  void patchSettings({ keepWindowOpen: !(settings?.keepWindowOpen ?? false) })
                }
              >
                <Pin className="size-4" />
              </IconToggle>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    className="text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-foreground inline-flex size-8 items-center justify-center rounded-md focus-visible:outline-2 focus-visible:outline-offset-2"
                    aria-label={t("archive.progress.misc")}
                    title={t("archive.progress.misc")}
                  >
                    <Settings2 className="size-4" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  <DropdownMenuCheckboxItem
                    checked={settings?.minimizeToTray ?? false}
                    onCheckedChange={(checked) => void patchSettings({ minimizeToTray: checked })}
                    onSelect={(event) => event.preventDefault()}
                  >
                    {t("archive.progress.minimizeToTray")}
                  </DropdownMenuCheckboxItem>
                  <DropdownMenuCheckboxItem
                    checked={settings?.lowPriority ?? false}
                    onCheckedChange={(checked) => void patchSettings({ lowPriority: checked })}
                    onSelect={(event) => event.preventDefault()}
                  >
                    {t("archive.progress.lowPriority")}
                  </DropdownMenuCheckboxItem>
                  <DropdownMenuCheckboxItem
                    checked={settings?.deleteAfterExtract ?? false}
                    onCheckedChange={(checked) =>
                      void patchSettings({ deleteAfterExtract: checked })
                    }
                    onSelect={(event) => event.preventDefault()}
                  >
                    {t("archive.progress.deleteAfterExtract")}
                  </DropdownMenuCheckboxItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
            <Button size="sm" onClick={() => void requestClose()}>
              {t("archive.progress.close")}
            </Button>
          </div>
        </div>
      )}
    </WindowFrame>
  );
}

function ProgressRow({
  percent,
  label,
  time,
  tone,
  ariaLabel,
}: {
  percent: number;
  label: string;
  time: string;
  tone: string;
  ariaLabel: string;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="text-muted-foreground font-medium">{label}</span>
        <span className="text-foreground shrink-0 tabular-nums">
          {`${percent}%`}
          <span className="text-muted-foreground mx-1.5">·</span>
          {time}
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={ariaLabel}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        className="bg-secondary h-3 w-full overflow-hidden rounded-full shadow-inner"
      >
        <div
          className={cn("h-full rounded-full transition-all duration-150", tone)}
          style={{ width: `${percent}%` }}
        />
      </div>
    </div>
  );
}

function IconToggle({
  label,
  pressed,
  onClick,
  disabled,
  children,
}: {
  label: string;
  pressed: boolean;
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "focus-visible:outline-foreground inline-flex size-8 items-center justify-center rounded-md transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 disabled:pointer-events-none disabled:opacity-40",
        pressed
          ? "bg-primary/15 text-primary"
          : "text-muted-foreground hover:bg-accent hover:text-foreground"
      )}
    >
      {children}
    </button>
  );
}
