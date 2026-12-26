// Ported from Argus (https://github.com/Ray-lea/Argus), AGPL-3.0-or-later.
// See docs/UPSTREAM_PROJECTS.md for the porting record.

// "Who is using this file?" — opened from the toolbar or by dropping files on
// the task manager page.

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  ChevronDown,
  ChevronRight,
  CircleHelp,
  ExternalLink,
  File,
  Folder,
  FolderSearch,
  Loader2,
  LockKeyhole,
  RefreshCw,
  Square,
  X,
} from "lucide-react";
import {
  argusFindLockers,
  argusPickPath,
  isArgusError,
  type ArgusError,
  type LockReport,
  type Locker,
  type ProcessRow,
  type ServiceStatus,
} from "@/commands";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ServiceBadge } from "@/components/task-manager/service-badge";
import { ProcessIcon } from "@/components/task-manager/process-icon";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";

type State =
  | { kind: "idle" }
  | { kind: "searching" }
  | { kind: "done"; report: LockReport }
  | { kind: "error"; message: string };

const TAGGED = ["service", "explorer", "console", "critical"] as const;
type TaggedKind = (typeof TAGGED)[number];
const isTagged = (kind: Locker["kind"]): kind is TaggedKind =>
  (TAGGED as readonly string[]).includes(kind);

const baseName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
const parentPath = (p: string) => {
  const parts = p.split(/[\\/]/);
  parts.pop();
  return parts.join("\\");
};

const KIND_TONE: Record<TaggedKind, string> = {
  service: "border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-400",
  explorer: "border-violet-500/30 bg-violet-500/10 text-violet-700 dark:text-violet-400",
  console: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400",
  critical: "border-destructive/30 bg-destructive/10 text-destructive",
};

export type FileLockController = {
  open: (paths?: string[]) => void;
  dragging: boolean;
  overlay: ReactNode;
  dialog: ReactNode;
};

/**
 * Owns the file-lock dialog and the window's drag-and-drop listener. Mounted
 * once on the task manager page so a drop anywhere on the page opens it.
 */
export function useFileLockDialog(
  processes: ProcessRow[],
  revealProcess: (pid: number) => void,
  killProcess: (pid: number, createTime: number) => Promise<void>,
  service: ServiceStatus | null = null,
  openSettings?: () => void
): FileLockController {
  const { t } = useAppTranslation();
  const [open, setOpen] = useState(false);
  const [paths, setPaths] = useState<string[]>([]);
  const [state, setState] = useState<State>({ kind: "idle" });
  const [dragging, setDragging] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [endingPid, setEndingPid] = useState<number | null>(null);
  const searchVersion = useRef(0);
  const processesRef = useRef(processes);
  const stateRef = useRef(state);
  processesRef.current = processes;
  stateRef.current = state;

  const search = useCallback(
    async (selectedPaths: string[]) => {
      if (selectedPaths.length === 0) return;
      const version = ++searchVersion.current;
      setState({ kind: "searching" });
      try {
        const report = await argusFindLockers(selectedPaths);
        if (version === searchVersion.current) {
          setState({ kind: "done", report });
        }
      } catch (failure) {
        if (version !== searchVersion.current) return;
        const err = failure as ArgusError;
        const message = isArgusError(err)
          ? err.code === "not-found"
            ? t("fileLock.error.notFound")
            : (err.detail ?? err.message)
          : String(failure);
        setState({ kind: "error", message });
      }
    },
    [t]
  );

  const openDialog = useCallback(
    (newPaths?: string[]) => {
      setOpen(true);
      if (newPaths && newPaths.length > 0) {
        setPaths(newPaths);
        setDetailsOpen(false);
        void search(newPaths);
      }
    },
    [search]
  );

  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    void getCurrentWebview()
      .onDragDropEvent(({ payload }) => {
        if (payload.type === "enter" || payload.type === "over") {
          setDragging(true);
        } else if (payload.type === "drop") {
          setDragging(false);
          if (payload.paths.length > 0) openDialog(payload.paths);
        } else {
          setDragging(false);
        }
      })
      .then((stop) => {
        if (cancelled) stop();
        else unlisten = stop;
      })
      .catch((error: unknown) => console.error("Failed to watch for dropped files:", error));
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [openDialog]);

  const pick = useCallback(
    async (folder: boolean) => {
      const picked = await argusPickPath(folder).catch(() => null);
      if (picked) openDialog([picked]);
    },
    [openDialog]
  );

  const recheck = useCallback(() => {
    void search(paths);
  }, [paths, search]);

  const removePath = useCallback((target: string) => {
    setPaths((current) => current.filter((p) => p !== target));
  }, []);

  const endLocker = useCallback(
    async (locker: Locker) => {
      setEndingPid(locker.pid);
      try {
        await killProcess(locker.pid, locker.createTime);
        await search(paths);
      } finally {
        setEndingPid(null);
      }
    },
    [killProcess, paths, search]
  );

  const procOf = useCallback(
    (locker: Locker): ProcessRow | undefined =>
      processesRef.current.find((p) => p.pid === locker.pid && p.createTime === locker.createTime),
    []
  );

  const report = state.kind === "done" ? state.report : null;
  const searching = state.kind === "searching";
  const handles = report?.handles ?? null;
  const serviceReady =
    service !== null && service.state === "running" && service.authorized && !service.error;
  const needsService =
    report !== null && handles !== null && !handles.viaService && !handles.elevated;
  const notes = report
    ? [
        report.handles && !report.handles.available ? t("fileLock.handles.unfinished") : null,
        report.handles &&
        (report.handles.deniedProcesses > 0 ||
          report.handles.skipped > 0 ||
          report.handles.timeouts > 0 ||
          report.handles.truncated)
          ? t("fileLock.incomplete", {
              denied: report.handles.deniedProcesses,
              skipped: report.handles.skipped,
              timeouts: report.handles.timeouts,
              limit: report.handles.truncated ? t("fileLock.limitReached") : "",
            })
          : null,
        report.unchecked > 0 ? t("fileLock.unchecked", { count: report.unchecked }) : null,
        report.truncated
          ? t("fileLock.truncated", { count: report.filesChecked + report.unchecked })
          : null,
        report.handles?.error ?? null,
        report.restartError ?? null,
      ].filter((line): line is string => Boolean(line))
    : [];

  return {
    dragging,
    open: openDialog,
    overlay: dragging ? (
      <div
        aria-hidden="true"
        className="border-primary bg-background/95 pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed text-center"
      >
        <LockKeyhole className="text-primary size-8" aria-hidden="true" />
        <p className="text-sm font-medium">{t("fileLock.drop")}</p>
      </div>
    ) : null,
    dialog: (
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="flex h-[min(78vh,640px)] max-h-[85vh] max-w-4xl flex-col gap-0 overflow-hidden p-0">
          <DialogHeader className="shrink-0 gap-1 border-b px-5 py-4 pr-12">
            <DialogTitle className="flex items-center gap-2">
              <LockKeyhole className="text-muted-foreground size-4" aria-hidden="true" />
              {t("fileLock.title")}
            </DialogTitle>
            <DialogDescription>{t("fileLock.intro")}</DialogDescription>
          </DialogHeader>

          <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
            {/* Targets & controls */}
            <aside className="border-border flex shrink-0 flex-col gap-3 border-b p-4 sm:w-64 sm:border-r sm:border-b-0">
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
                  {t("fileLock.targets")}
                </span>
                {paths.length > 0 && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-muted-foreground h-6 px-1.5 text-xs"
                    disabled={searching}
                    onClick={() => {
                      setPaths([]);
                      setState({ kind: "idle" });
                      searchVersion.current++;
                    }}
                  >
                    {t("fileLock.clear")}
                  </Button>
                )}
              </div>

              <div className="flex flex-wrap gap-1.5">
                <Button variant="outline" size="sm" onClick={() => void pick(false)}>
                  <File />
                  {t("fileLock.pickFile")}
                </Button>
                <Button variant="outline" size="sm" onClick={() => void pick(true)}>
                  <Folder />
                  {t("fileLock.pickFolder")}
                </Button>
              </div>

              {paths.length > 0 ? (
                <div className="flex min-h-0 flex-col gap-1.5 overflow-y-auto">
                  {paths.map((p) => (
                    <div
                      key={p}
                      className="bg-muted/40 group flex min-w-0 items-center gap-2 rounded-md border px-2 py-1.5"
                    >
                      <FolderSearch
                        className="text-muted-foreground size-3.5 shrink-0"
                        aria-hidden
                      />
                      <div className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate text-xs font-medium" title={p}>
                          {baseName(p)}
                        </span>
                        <span className="text-muted-foreground truncate text-[11px]" title={p}>
                          {parentPath(p)}
                        </span>
                      </div>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="text-muted-foreground size-5 shrink-0 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                        title={t("fileLock.remove")}
                        disabled={searching}
                        onClick={() => removePath(p)}
                      >
                        <X className="size-3" />
                      </Button>
                    </div>
                  ))}
                  <Button variant="secondary" size="sm" disabled={searching} onClick={recheck}>
                    {searching ? <Loader2 className="animate-spin" /> : <RefreshCw />}
                    {t("fileLock.recheck")}
                  </Button>
                </div>
              ) : (
                <div className="border-border bg-muted/20 text-muted-foreground flex flex-col items-center gap-1.5 rounded-lg border border-dashed px-3 py-5 text-center text-xs">
                  <FolderSearch className="size-5" aria-hidden="true" />
                  <span>{t("fileLock.dropZone")}</span>
                </div>
              )}

              {needsService && (
                <div className="mt-auto rounded-md border border-amber-500/30 bg-amber-500/5 p-2.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-amber-700 dark:text-amber-400">
                      {t("fileLock.serviceHint")}
                    </span>
                    {!serviceReady && <ServiceBadge service={service} />}
                  </div>
                  {openSettings && (
                    <Button
                      variant="link"
                      size="sm"
                      className="mt-1.5 h-auto p-0 text-xs text-amber-700 dark:text-amber-400"
                      onClick={openSettings}
                    >
                      {t("fileLock.openSettings")}
                    </Button>
                  )}
                </div>
              )}
            </aside>

            {/* Results */}
            <section aria-live="polite" className="flex min-h-0 min-w-0 flex-1 flex-col">
              <div className="border-border flex shrink-0 items-center justify-between gap-2 border-b px-4 py-2.5">
                <span className="text-sm font-medium">
                  {searching
                    ? t("fileLock.checking")
                    : report
                      ? report.lockers.length > 0
                        ? t("fileLock.found", { count: report.lockers.length })
                        : t("fileLock.none")
                      : t("fileLock.results")}
                </span>
                {searching && <Loader2 className="text-muted-foreground size-4 animate-spin" />}
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto">
                {searching || state.kind === "error" || !report ? (
                  <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
                    {state.kind === "error" ? (
                      <>
                        <CircleHelp className="text-destructive size-6" aria-hidden="true" />
                        <p className="text-destructive text-sm">{state.message}</p>
                      </>
                    ) : searching ? (
                      <p className="text-muted-foreground text-sm">{t("fileLock.checking")}</p>
                    ) : (
                      <>
                        <FolderSearch className="text-muted-foreground size-8" aria-hidden="true" />
                        <p className="text-muted-foreground text-sm">{t("fileLock.dropHint")}</p>
                      </>
                    )}
                  </div>
                ) : report.lockers.length === 0 ? (
                  <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
                    <CircleHelp className="text-muted-foreground size-8" aria-hidden="true" />
                    <p className="text-muted-foreground text-sm">{t("fileLock.none")}</p>
                    {notes.length > 0 && (
                      <p className="text-muted-foreground text-xs">{notes.join(" ")}</p>
                    )}
                  </div>
                ) : (
                  <div className="flex flex-col">
                    {report.lockers.map((locker) => {
                      const proc = procOf(locker);
                      const label = isTagged(locker.kind)
                        ? t(`fileLock.kind.${locker.kind}`)
                        : null;
                      return (
                        <div
                          key={`${locker.pid}-${locker.createTime}`}
                          className="border-border hover:bg-muted/30 flex items-center gap-3 border-b px-4 py-2.5"
                        >
                          <ProcessIcon
                            process={{
                              icon: proc?.icon ?? null,
                              path: proc?.path ?? null,
                              webView: proc?.webView ?? undefined,
                            }}
                          />
                          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                            <div className="flex min-w-0 items-center gap-2">
                              <span className="truncate text-sm font-medium">
                                {proc?.description ?? locker.appName}
                              </span>
                              {label && (
                                <Badge
                                  variant="outline"
                                  className={cn(
                                    "px-1.5 py-0 text-[11px]",
                                    isTagged(locker.kind) ? KIND_TONE[locker.kind] : ""
                                  )}
                                >
                                  {label}
                                </Badge>
                              )}
                            </div>
                            <div className="text-muted-foreground flex min-w-0 items-center gap-1.5 truncate text-xs">
                              <span className="shrink-0">{proc?.name ?? locker.appName}</span>
                              <span>·</span>
                              <span className="shrink-0">PID {locker.pid}</span>
                              {locker.service && (
                                <>
                                  <span>·</span>
                                  <span className="truncate">
                                    {t("fileLock.service", { name: locker.service })}
                                  </span>
                                </>
                              )}
                            </div>
                            {locker.handlePath && (
                              <div
                                className="text-muted-foreground truncate text-[11px]"
                                title={locker.handlePath}
                              >
                                {locker.handlePath}
                              </div>
                            )}
                          </div>
                          {locker.handleCount > 0 && (
                            <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
                              {t("fileLock.handleCount", { count: locker.handleCount })}
                            </span>
                          )}
                          <div className="flex shrink-0 items-center gap-1">
                            <Button
                              variant="ghost"
                              size="icon"
                              className="size-7"
                              title={t("fileLock.showProcess")}
                              disabled={!proc}
                              onClick={() => {
                                setOpen(false);
                                revealProcess(locker.pid);
                              }}
                            >
                              <ExternalLink className="size-4" />
                            </Button>
                            <Button
                              variant="outline"
                              size="sm"
                              className="h-7 px-2 text-xs"
                              disabled={locker.createTime <= 0 || endingPid !== null}
                              onClick={() => void endLocker(locker)}
                            >
                              {endingPid === locker.pid ? (
                                <Loader2 className="animate-spin" />
                              ) : (
                                <Square className="size-3" />
                              )}
                              {t("fileLock.end")}
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {report && (
                <div className="border-border shrink-0 border-t px-4 py-2">
                  <button
                    type="button"
                    aria-expanded={detailsOpen}
                    onClick={() => setDetailsOpen((v) => !v)}
                    className="text-muted-foreground hover:text-foreground flex w-full items-center gap-1.5 text-xs"
                  >
                    {detailsOpen ? (
                      <ChevronDown className="size-3.5" />
                    ) : (
                      <ChevronRight className="size-3.5" />
                    )}
                    {t("fileLock.details")}
                    {notes.length > 0 && (
                      <Badge variant="outline" className="ml-1 px-1.5 py-0 text-[11px]">
                        {notes.length}
                      </Badge>
                    )}
                  </button>
                  {detailsOpen && (
                    <div className="text-muted-foreground mt-2 flex flex-col gap-1 text-xs">
                      <p>
                        {t("fileLock.checked", {
                          count: report.filesChecked,
                          handles: handles?.available
                            ? t(
                                handles.viaService
                                  ? "fileLock.handles.service"
                                  : "fileLock.handles.local",
                                { count: handles.checked }
                              )
                            : "",
                        })}
                      </p>
                      {notes.map((line, index) => (
                        <p key={index}>{line}</p>
                      ))}
                      <p>{t("fileLock.footerHint")}</p>
                    </div>
                  )}
                </div>
              )}
            </section>
          </div>
        </DialogContent>
      </Dialog>
    ),
  };
}
