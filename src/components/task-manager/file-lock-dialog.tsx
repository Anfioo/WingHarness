// Ported from Argus (https://github.com/Ray-lea/Argus), AGPL-3.0-or-later.
// See docs/UPSTREAM_PROJECTS.md for the porting record.

// "Who is using this file?" — opened from the toolbar or by dropping files on
// the task manager page.

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { ExternalLink, Folder, FolderSearch, LockKeyhole, RefreshCw, Square } from "lucide-react";
import {
  argusFindLockers,
  argusPickPath,
  isArgusError,
  type ArgusError,
  type LockReport,
  type Locker,
  type ProcessRow,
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
import { Progress } from "@/components/ui/progress";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { ProcessIcon } from "@/components/task-manager/process-icon";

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
  killProcess: (pid: number, createTime: number) => Promise<void>
): FileLockController {
  const { t } = useAppTranslation();
  const [open, setOpen] = useState(false);
  const [paths, setPaths] = useState<string[]>([]);
  const [state, setState] = useState<State>({ kind: "idle" });
  const [dragging, setDragging] = useState(false);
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

  const endLocker = useCallback(
    async (locker: Locker) => {
      await killProcess(locker.pid, locker.createTime);
      await search(paths);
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
        <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <LockKeyhole className="size-5" aria-hidden="true" />
              {t("fileLock.title")}
            </DialogTitle>
            <DialogDescription>{t("fileLock.intro")}</DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-3">
            {paths.length > 0 ? (
              <div className="flex flex-col gap-1.5">
                {paths.map((p) => (
                  <div
                    key={p}
                    title={p}
                    className="bg-muted/50 flex min-w-0 items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs"
                  >
                    <span className="text-foreground shrink-0 font-medium">{baseName(p)}</span>
                    <span className="text-muted-foreground truncate">{p}</span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="border-border bg-muted/30 text-muted-foreground flex flex-col items-center gap-2 rounded-lg border border-dashed px-4 py-6 text-center text-sm">
                <FolderSearch className="size-6" aria-hidden="true" />
                <span>{t("fileLock.dropZone")}</span>
              </div>
            )}

            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" onClick={() => void pick(false)}>
                {t("fileLock.pickFile")}
              </Button>
              <Button variant="outline" size="sm" onClick={() => void pick(true)}>
                <Folder className="size-4" />
                {t("fileLock.pickFolder")}
              </Button>
              {paths.length > 0 && (
                <Button variant="ghost" size="sm" disabled={searching} onClick={recheck}>
                  <RefreshCw className="size-4" />
                  {t("fileLock.recheck")}
                </Button>
              )}
            </div>

            <div aria-live="polite" className="flex flex-col gap-2">
              {searching && (
                <>
                  <p className="text-muted-foreground text-sm">{t("fileLock.checking")}</p>
                  <Progress value={undefined} />
                </>
              )}
              {state.kind === "error" && (
                <p className="text-destructive text-sm">{state.message}</p>
              )}
              {report && (
                <div className="flex flex-col gap-3">
                  {report.lockers.length === 0 ? (
                    <p className="text-muted-foreground text-sm">{t("fileLock.none")}</p>
                  ) : (
                    <>
                      <p className="text-sm font-medium">
                        {t("fileLock.found", { count: report.lockers.length })}
                      </p>
                      <div className="flex flex-col gap-1.5">
                        {report.lockers.map((locker) => {
                          const proc = procOf(locker);
                          const label = isTagged(locker.kind)
                            ? t(`fileLock.kind.${locker.kind}`)
                            : null;
                          return (
                            <div
                              key={`${locker.pid}-${locker.createTime}`}
                              className="border-border flex min-w-0 items-center gap-2.5 rounded-md border px-2.5 py-2"
                            >
                              <ProcessIcon
                                process={{
                                  icon: proc?.icon ?? null,
                                  path: proc?.path ?? null,
                                  webView: proc?.webView ?? undefined,
                                }}
                              />
                              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                                <div className="truncate text-sm font-medium">
                                  {proc?.description ?? locker.appName}
                                </div>
                                <div className="text-muted-foreground truncate text-xs">
                                  {proc?.name ?? locker.appName} · PID {locker.pid}
                                  {locker.service &&
                                    ` ${t("fileLock.service", { name: locker.service })}`}
                                </div>
                                {locker.handlePath && (
                                  <div
                                    className="text-muted-foreground truncate text-xs"
                                    title={locker.handlePath}
                                  >
                                    {locker.handlePath}
                                  </div>
                                )}
                              </div>
                              {label && <Badge variant="secondary">{label}</Badge>}
                              {locker.handleCount > 0 && (
                                <Badge variant="outline">
                                  {t("fileLock.handleCount", { count: locker.handleCount })}
                                </Badge>
                              )}
                              <Button
                                variant="ghost"
                                size="icon"
                                className="size-7 shrink-0"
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
                                className="shrink-0"
                                disabled={locker.createTime <= 0}
                                onClick={() => void endLocker(locker)}
                              >
                                <Square className="size-3.5" />
                                {t("fileLock.end")}
                              </Button>
                            </div>
                          );
                        })}
                      </div>
                    </>
                  )}

                  {report.handles && (
                    <>
                      <p className="text-muted-foreground text-xs">
                        {t("fileLock.checked", {
                          count: report.filesChecked,
                          handles: report.handles.available
                            ? t(
                                report.handles.viaService
                                  ? "fileLock.handles.service"
                                  : "fileLock.handles.local",
                                { count: report.handles.checked }
                              )
                            : t("fileLock.handles.unfinished"),
                        })}
                      </p>
                      {(report.handles.deniedProcesses > 0 ||
                        report.handles.skipped > 0 ||
                        report.handles.timeouts > 0 ||
                        report.handles.truncated) && (
                        <p className="text-muted-foreground text-xs">
                          {t("fileLock.incomplete", {
                            denied: report.handles.deniedProcesses,
                            skipped: report.handles.skipped,
                            timeouts: report.handles.timeouts,
                            limit: report.handles.truncated ? t("fileLock.limitReached") : "",
                          })}
                        </p>
                      )}
                      {!report.handles.viaService && !report.handles.elevated && (
                        <p className="text-muted-foreground text-xs">{t("fileLock.serviceHint")}</p>
                      )}
                      {report.handles.error && (
                        <p className="text-muted-foreground text-xs">{report.handles.error}</p>
                      )}
                    </>
                  )}
                  {report.restartError && (
                    <p className="text-muted-foreground text-xs">{report.restartError}</p>
                  )}
                  {report.unchecked > 0 && (
                    <p className="text-muted-foreground text-xs">
                      {t("fileLock.unchecked", { count: report.unchecked })}
                    </p>
                  )}
                  {report.truncated && (
                    <p className="text-muted-foreground text-xs">
                      {t("fileLock.truncated", {
                        count: report.filesChecked + report.unchecked,
                      })}
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center justify-between gap-3">
            <span className="text-muted-foreground text-xs">{t("fileLock.footerHint")}</span>
            <Button variant="outline" size="sm" onClick={() => setOpen(false)}>
              {t("common.close")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    ),
  };
}
