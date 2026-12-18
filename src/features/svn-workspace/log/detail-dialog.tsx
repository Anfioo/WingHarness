import { useState } from "react";
import { toast } from "sonner";
import {
  AlertTriangle,
  Copy,
  Diff,
  FolderOpen,
  Loader2,
  MessageSquare,
  RotateCcw,
  UserRoundSearch,
} from "lucide-react";
import type { SvnInfo, SvnLogEntry, SvnLogPath } from "@/lib/svn-core/types";
import { writeClipboardText } from "@/lib/svn-core/clipboard";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/svn-workspace/status-badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { revealWorkspaceFile } from "@/commands";
import { useSvnWorkspaceStore } from "@/features/svn-workspace/store";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { openSvnDiffWindow } from "@/lib/svn-windows";
import { cn } from "@/lib/utils";
import { changedPathDiffTarget, formatLogDate, workspaceRelativeForRepoPath } from "./model";

/**
 * The revision detail dialog: author/date, the full commit message and the
 * changed paths, each of which can be diffed, blamed (when it maps into the
 * working copy) or revealed in Explorer. Mirrors the reference's `LogView`
 * detail dialog, plus the copy affordances this project adds to its log rows.
 */
export function LogDetailDialog({
  entry,
  open,
  onOpenChange,
}: {
  entry: SvnLogEntry | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t, language } = useAppTranslation();
  const workspacePath = useSvnWorkspaceStore((state) => state.workspacePath);
  const svnInfo = useSvnWorkspaceStore((state) => state.svnInfo);
  const openBlame = useSvnWorkspaceStore((state) => state.openBlame);
  const [pending, setPending] = useState<{
    key: string;
    action: "diff" | "reveal";
  } | null>(null);
  const [rowError, setRowError] = useState<{
    key: string;
    index: number;
    changed: SvnLogPath;
    action: "diff" | "reveal";
    message: string;
  } | null>(null);

  if (!entry) return null;

  const copy = async (value: string, key: string) => {
    try {
      await writeClipboardText(value);
      toast.success(t(key));
    } catch {
      toast.error(t("svnWorkspace.log.toast.copyFailed"));
    }
  };

  // A window of its own, not the sidebar's diff panel: handing the diff to the
  // sidebar would switch this window away from the log, losing its page and its
  // filters. The dialog stays open, so several changed paths of the same revision
  // can be opened one after another without losing the revision's context.
  // A failure is reported under that path with a retry; only that action is
  // disabled while the request is in flight.
  const openChangedDiff = async (changed: SvnLogPath, info: SvnInfo | null, index: number) => {
    if (!workspacePath) return;
    const key = `${entry.revision}:${index}:${changed.path}`;
    if (pending?.key === key && pending.action === "diff") return;
    setPending({ key, action: "diff" });
    setRowError((previous) =>
      previous?.key === key && previous.action === "diff" ? null : previous
    );
    try {
      await openSvnDiffWindow(
        workspacePath,
        changedPathDiffTarget(changed.path, info, entry.revision, changed.action)
      );
      setRowError((previous) => (previous?.key === key ? null : previous));
    } catch (error) {
      console.error("Failed to open the revision diff window:", error);
      setRowError({
        key,
        index,
        changed,
        action: "diff",
        message: String(error),
      });
      toast.error(t("svnWorkspace.log.detail.openDiffFailed"), {
        description: String(error),
      });
    } finally {
      setPending((previous) =>
        previous?.key === key && previous.action === "diff" ? null : previous
      );
    }
  };

  const openChangedBlame = (changed: SvnLogPath) => {
    const relative = workspaceRelativeForRepoPath(changed.path, svnInfo);
    if (!relative) return;
    openBlame(relative);
    onOpenChange(false);
  };

  const revealChanged = async (changed: SvnLogPath, index: number) => {
    if (!workspacePath) return;
    const relative = workspaceRelativeForRepoPath(changed.path, svnInfo);
    if (!relative) return;
    const key = `${entry.revision}:${index}:${changed.path}`;
    if (pending?.key === key && pending.action === "reveal") return;
    setPending({ key, action: "reveal" });
    setRowError((previous) =>
      previous?.key === key && previous.action === "reveal" ? null : previous
    );
    try {
      await revealWorkspaceFile(workspacePath, relative);
      setRowError((previous) => (previous?.key === key ? null : previous));
    } catch (error) {
      console.error("Failed to reveal the changed path:", error);
      setRowError({
        key,
        index,
        changed,
        action: "reveal",
        message: String(error),
      });
      toast.error(t("svnWorkspace.log.detail.revealFailed"), {
        description: String(error),
      });
    } finally {
      setPending((previous) =>
        previous?.key === key && previous.action === "reveal" ? null : previous
      );
    }
  };

  const retryRowError = () => {
    if (!rowError) return;
    if (rowError.action === "diff") {
      void openChangedDiff(rowError.changed, svnInfo, rowError.index);
    } else {
      void revealChanged(rowError.changed, rowError.index);
    }
  };

  const changedPaths = entry.changedPaths ?? [];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] flex-col gap-0 p-0 sm:max-w-3xl">
        <DialogHeader className="border-border border-b px-5 py-3">
          <div className="flex items-center gap-2">
            <DialogTitle className="font-mono text-sm">
              {t("svnWorkspace.log.detail.title", { revision: entry.revision })}
            </DialogTitle>
            <div className="ml-auto flex items-center gap-1">
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={t("svnWorkspace.log.detail.copyRevision")}
                title={t("svnWorkspace.log.detail.copyRevision")}
                onClick={() =>
                  void copy(String(entry.revision), "svnWorkspace.log.toast.revisionCopied")
                }
              >
                <Copy className="size-3.5" />
              </Button>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={t("svnWorkspace.log.detail.copyMessage")}
                title={t("svnWorkspace.log.detail.copyMessage")}
                onClick={() => void copy(entry.message, "svnWorkspace.log.toast.messageCopied")}
              >
                <MessageSquare className="size-3.5" />
              </Button>
            </div>
          </div>
          <DialogDescription className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
            <span className="flex items-center gap-1.5">
              <span className="text-muted-foreground">{t("svnWorkspace.log.author")}</span>
              <span className="text-foreground">{entry.author || "—"}</span>
            </span>
            <span className="flex items-center gap-1.5">
              <span className="text-muted-foreground">{t("svnWorkspace.log.date")}</span>
              <span className="text-foreground">{formatLogDate(entry.date, language)}</span>
            </span>
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-4 overflow-auto px-5 py-4">
          <div>
            <p className="text-muted-foreground mb-1.5 text-xs font-medium">
              {t("svnWorkspace.log.message")}
            </p>
            <pre className="border-border bg-muted/40 max-h-52 overflow-auto rounded-md border p-2.5 font-sans text-xs leading-relaxed [overflow-wrap:anywhere] whitespace-pre-wrap">
              {entry.message || "—"}
            </pre>
          </div>

          <div>
            <p className="text-muted-foreground mb-1.5 text-xs font-medium">
              {t("svnWorkspace.log.detail.changedPaths")}{" "}
              <span className="tabular-nums">({changedPaths.length})</span>
            </p>
            {changedPaths.length === 0 ? (
              <p className="text-muted-foreground text-xs">
                {t("svnWorkspace.log.detail.noChangedPaths")}
              </p>
            ) : (
              <ul className="divide-border border-border divide-y rounded-md border">
                {changedPaths.map((changed, index) => {
                  const relative = workspaceRelativeForRepoPath(changed.path, svnInfo);
                  const changedDeleted = changed.action === "D";
                  const revealable = Boolean(relative) && !changedDeleted;
                  const key = `${entry.revision}:${index}:${changed.path}`;
                  const pendingDiff = pending?.key === key && pending.action === "diff";
                  const pendingReveal = pending?.key === key && pending.action === "reveal";
                  const error = rowError?.key === key ? rowError : null;
                  return (
                    <li
                      key={`${changed.path}-${index}`}
                      className="hover:bg-muted/40 group px-2 py-1"
                    >
                      <div className="flex items-start gap-2">
                        <StatusBadge code={changed.action} className="mt-0.5 shrink-0" />
                        <div className="min-w-0 flex-1">
                          <button
                            type="button"
                            disabled={pendingDiff}
                            className="block max-w-full truncate text-left font-mono text-xs hover:underline disabled:cursor-default disabled:no-underline disabled:opacity-60"
                            title={changed.path}
                            onClick={() => void openChangedDiff(changed, svnInfo, index)}
                          >
                            {changed.path}
                          </button>
                          {error ? (
                            <div className="mt-1 flex flex-wrap items-start gap-x-2 gap-y-1 text-xs">
                              <p className="text-foreground m-0 flex min-w-0 items-start gap-1.5 [overflow-wrap:anywhere] break-words select-text">
                                <AlertTriangle className="mt-0.5 size-3 shrink-0 text-red-600 dark:text-red-400" />
                                <span className="min-w-0">
                                  <span className="font-medium">
                                    {error.action === "diff"
                                      ? t("svnWorkspace.log.detail.openDiffFailed")
                                      : t("svnWorkspace.log.detail.revealFailed")}
                                  </span>
                                  {error.message ? (
                                    <span className="text-muted-foreground"> {error.message}</span>
                                  ) : null}
                                </span>
                              </p>
                              <Button
                                variant="outline"
                                size="xs"
                                disabled={pending?.key === key}
                                onClick={retryRowError}
                              >
                                <RotateCcw className="size-3" />
                                {t("svnWorkspace.log.detail.retry")}
                              </Button>
                            </div>
                          ) : null}
                        </div>
                        <span
                          className={cn(
                            "flex shrink-0 items-center gap-0.5 transition-opacity",
                            "opacity-0 group-hover:opacity-100 focus-within:opacity-100"
                          )}
                        >
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            disabled={pendingDiff}
                            aria-label={t("svnWorkspace.log.detail.openDiff")}
                            title={t("svnWorkspace.log.detail.openDiff")}
                            onClick={() => void openChangedDiff(changed, svnInfo, index)}
                          >
                            {pendingDiff ? (
                              <Loader2 className="size-3.5 animate-spin" />
                            ) : (
                              <Diff className="size-3.5" />
                            )}
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            disabled={!relative}
                            aria-label={t("svnWorkspace.log.detail.openBlame")}
                            title={t("svnWorkspace.log.detail.openBlame")}
                            onClick={() => openChangedBlame(changed)}
                          >
                            <UserRoundSearch className="size-3.5" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            disabled={!revealable || pendingReveal}
                            aria-label={t("svnWorkspace.log.detail.reveal")}
                            title={t("svnWorkspace.log.detail.reveal")}
                            onClick={() => void revealChanged(changed, index)}
                          >
                            {pendingReveal ? (
                              <Loader2 className="size-3.5 animate-spin" />
                            ) : (
                              <FolderOpen className="size-3.5" />
                            )}
                          </Button>
                        </span>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>

        <DialogFooter className="border-border border-t px-5 py-3">
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            {t("svnWorkspace.log.close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default LogDetailDialog;
