// The action progress dialog: the script running one command at a time, with
// the live output below. It cannot be dismissed while a command is running;
// once the action ends the tab closes it or leaves the failure output open.

import { useEffect, useId, useRef, useState } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";

import type { MiseErrorCode, MiseHealthLevel } from "@/commands";
import { StatusBadge } from "@/components/mise/status-badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Progress } from "@/components/ui/progress";
import { useAppTranslation } from "@/hooks/use-app-translation";
import type { MiseToolProgressStatus } from "@/hooks/use-mise-tools";
import { miseErrorKey } from "@/lib/mise/error-key";

export type ActionProgressDialogProps = {
  open: boolean;
  title: string;
  totalCommands: number;
  completedCommands: number;
  currentCommand: string;
  /** One-based index of the running command; 0 before the first one starts. */
  commandIndex: number;
  logs: string[];
  status: MiseToolProgressStatus;
  errorCode: MiseErrorCode | null;
  onOpenChange: (open: boolean) => void;
};

const STATUS_LEVEL: Record<MiseToolProgressStatus, MiseHealthLevel> = {
  running: "info",
  success: "healthy",
  failure: "critical",
};

const FOLLOW_THRESHOLD = 24;

export function ActionProgressDialog({
  open,
  title,
  totalCommands,
  completedCommands,
  currentCommand,
  commandIndex,
  logs,
  status,
  errorCode,
  onOpenChange,
}: ActionProgressDialogProps) {
  const { t } = useAppTranslation();
  const running = status === "running";
  const logRef = useRef<HTMLDivElement>(null);
  const followRef = useRef(true);
  const [showJump, setShowJump] = useState(false);
  const outputLabelId = useId();

  useEffect(() => {
    if (open) {
      followRef.current = true;
      setShowJump(false);
    }
  }, [open]);

  useEffect(() => {
    const element = logRef.current;
    if (!element || !followRef.current) return;
    element.scrollTop = element.scrollHeight;
  }, [logs]);

  const handleLogScroll = () => {
    const element = logRef.current;
    if (!element) return;
    const atBottom =
      element.scrollHeight - element.scrollTop - element.clientHeight <= FOLLOW_THRESHOLD;
    followRef.current = atBottom;
    setShowJump(!atBottom);
  };

  const jumpToLatest = () => {
    const element = logRef.current;
    followRef.current = true;
    setShowJump(false);
    if (element) element.scrollTop = element.scrollHeight;
  };

  const statusLabel =
    status === "running"
      ? t("mise.tools.progress.running")
      : status === "success"
        ? t("mise.history.status.success")
        : t("mise.history.status.failure");

  const knownTotal = totalCommands > 0;
  const clampedCompleted = Math.min(completedCommands, Math.max(totalCommands, 0));
  const percent = knownTotal
    ? Math.max(0, Math.min(100, (clampedCompleted / totalCommands) * 100))
    : 0;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && running) return;
        onOpenChange(next);
      }}
    >
      <DialogContent
        className="flex max-h-[85vh] flex-col gap-4 sm:max-w-2xl"
        showCloseButton={!running}
      >
        <DialogHeader className="shrink-0">
          <div className="flex min-w-0 flex-wrap items-center gap-2 pr-6">
            <span role="status">
              <StatusBadge level={STATUS_LEVEL[status]} label={statusLabel} />
            </span>
            <DialogTitle className="min-w-0 break-words">
              {title || t("mise.tools.progress.title")}
            </DialogTitle>
          </div>
          <DialogDescription>
            {knownTotal
              ? t("mise.tools.progress.command", {
                  index: Math.max(commandIndex, 1),
                  total: totalCommands,
                })
              : t("mise.tools.progress.starting")}
          </DialogDescription>
        </DialogHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
          {knownTotal ? (
            <div className="flex shrink-0 flex-col gap-1.5">
              <div
                role="progressbar"
                aria-label={t("mise.tools.progress.title")}
                aria-valuemin={0}
                aria-valuemax={totalCommands}
                aria-valuenow={clampedCompleted}
                aria-valuetext={t("mise.tools.progress.completed", {
                  completed: clampedCompleted,
                  total: totalCommands,
                })}
              >
                <Progress aria-hidden value={percent} />
              </div>
              <p role="status" className="text-muted-foreground text-xs tabular-nums">
                {t("mise.tools.progress.completed", {
                  completed: clampedCompleted,
                  total: totalCommands,
                })}
              </p>
            </div>
          ) : (
            <p
              role="status"
              className="text-muted-foreground flex shrink-0 items-center gap-2 text-xs"
            >
              <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden />
              {t("mise.tools.progress.starting")}
            </p>
          )}

          {currentCommand && (
            <pre className="bg-muted max-h-24 shrink-0 overflow-auto rounded-md px-3 py-2 font-mono text-xs leading-relaxed break-all whitespace-pre-wrap select-text">
              {currentCommand}
            </pre>
          )}

          <div className="flex min-h-0 flex-1 flex-col gap-1.5">
            <div className="flex shrink-0 items-center justify-between gap-2">
              <span id={outputLabelId} className="text-muted-foreground text-xs">
                {t("mise.tools.progress.output")}
              </span>
              {showJump && (
                <Button variant="ghost" size="xs" onClick={jumpToLatest}>
                  {t("mise.tools.progress.jumpToLatest")}
                </Button>
              )}
            </div>
            <div
              ref={logRef}
              role="log"
              aria-live="off"
              aria-labelledby={outputLabelId}
              tabIndex={0}
              onScroll={handleLogScroll}
              className="bg-muted/40 focus-visible:outline-foreground min-h-24 flex-1 overflow-y-auto rounded-md border p-3 font-mono text-xs leading-relaxed focus-visible:outline-2 focus-visible:outline-offset-2"
            >
              {logs.length === 0 ? (
                <span className="text-muted-foreground">{t("mise.tools.progress.starting")}</span>
              ) : (
                logs.map((line, index) => (
                  <p key={`${index}-${line}`} className="break-all whitespace-pre-wrap select-text">
                    {line}
                  </p>
                ))
              )}
            </div>
          </div>

          {status === "failure" && (
            <div className="text-foreground flex shrink-0 items-start gap-1.5 text-xs" role="alert">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-red-600 dark:text-red-400" />
              <div className="flex min-w-0 flex-col gap-1">
                <span>{t("mise.tools.progress.failure")}</span>
                {errorCode && <span className="break-words">{t(miseErrorKey(errorCode))}</span>}
              </div>
            </div>
          )}
        </div>

        <DialogFooter className="shrink-0">
          {running ? (
            <span className="text-muted-foreground text-xs">{t("mise.tools.action.busy")}</span>
          ) : (
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              {t("mise.tools.progress.close")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
