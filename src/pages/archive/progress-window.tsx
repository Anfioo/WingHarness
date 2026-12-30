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
        <div className="flex min-h-0 flex-1 flex-col gap-3 p-4">
          <ProgressRow
            percent={percent}
            time={timeText}
            tone="bg-primary"
            ariaLabel={t("archive.progress.total")}
          />
          <ProgressRow
            percent={currentPercent}
            time={timeText}
            tone="bg-emerald-600"
            ariaLabel={t("archive.progress.current")}
          />
          <div className="truncate text-sm" title={task.currentFile ?? task.label}>
            {task.currentFile ?? task.label}
          </div>

          <div className="border-border flex min-h-16 flex-1 flex-col items-center justify-center gap-2 rounded-md border p-3 text-center text-sm">
            {passwordNeeded ? (
              <>
                <p>{t("archive.tasks.needsPassword")}</p>
                <div className="flex w-full max-w-xs items-center gap-2">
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
              </>
            ) : status === "failed" ? (
              <>
                <div className="flex items-center gap-2">
                  <StatusIcon className="text-destructive size-4" />
                  <span>{percentText}</span>
                </div>
                {errorLabel && <p className="text-muted-foreground break-words">{errorLabel}</p>}
              </>
            ) : (
              <div className="flex flex-col items-center gap-2">
                <div className="flex items-center gap-2">
                  <StatusIcon
                    className={cn("size-4", status === "running" && "motion-safe:animate-spin")}
                  />
                  <span>{percentText}</span>
                </div>
                {canStart && (
                  <Button size="sm" disabled={busy} onClick={() => void startTask()}>
                    {t("archive.progress.start")}
                  </Button>
                )}
              </div>
            )}
            {actionError && <p className="text-destructive text-xs">{actionError}</p>}
          </div>

          <div className="flex items-center justify-between gap-2">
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
  time,
  tone,
  ariaLabel,
}: {
  percent: number;
  time: string;
  tone: string;
  ariaLabel: string;
}) {
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-xs">
        <span>{`${percent}%`}</span>
        <span className="tabular-nums">{time}</span>
      </div>
      <div
        role="progressbar"
        aria-label={ariaLabel}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        className="bg-muted h-5 w-full overflow-hidden rounded-sm border"
      >
        <div
          className={cn("h-full transition-all duration-150", tone)}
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
