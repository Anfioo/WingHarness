// One archive task: status, progress, nesting depth, destination, per-task
// actions and the password prompt of an encrypted archive.

import { useEffect, useState, type MouseEvent } from "react";
import {
  Archive,
  Ban,
  ChevronDown,
  CircleAlert,
  CircleCheck,
  Clock,
  FileArchive,
  FolderOpen,
  LoaderCircle,
  Lock,
  ScrollText,
  Square,
  SquareCheck,
  Trash2,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";
import { openPath, type ArchiveTaskStatus, type ArchiveTaskView } from "@/commands";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useArchiveTasks } from "@/hooks/use-archive-tasks";
import { useArchiveUi, useBlockingOverlay } from "@/hooks/use-archive-ui";
import { cn } from "@/lib/utils";

const STATUS_ICONS: Record<ArchiveTaskStatus, LucideIcon> = {
  pending: Clock,
  running: LoaderCircle,
  succeeded: CircleCheck,
  failed: CircleAlert,
  cancelled: Ban,
};

export interface ArchiveTaskCardProps {
  task: ArchiveTaskView;
  selected: boolean;
  onSelect: (id: string | null) => void;
}

export function ArchiveTaskCard({ task, selected, onSelect }: ArchiveTaskCardProps) {
  const { t } = useAppTranslation();
  const { cancel, remove, chooseExtractDestination, setPassword } = useArchiveTasks();
  const { setConsoleOpen } = useArchiveUi();
  const [password, setPasswordValue] = useState("");
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [openError, setOpenError] = useState(false);
  useBlockingOverlay(confirmRemove);

  useEffect(() => {
    setOpenError(false);
  }, [task.destination]);

  const running = task.status === "running";
  const canCancel = task.status === "pending" || running;
  const canRemove = !running;
  const progressValue = Math.min(
    100,
    Math.max(0, Math.round(Number.isFinite(task.progress) ? task.progress : 0))
  );
  const StatusIcon = STATUS_ICONS[task.status];
  const statusLabel = t(`archive.tasks.status.${task.status}`);

  const stop = (event: MouseEvent) => event.stopPropagation();

  const viewLogs = () => {
    onSelect(task.id);
    setConsoleOpen(true);
  };

  return (
    <div
      onClick={() => onSelect(task.id)}
      className={cn(
        "flex flex-col gap-2.5 rounded-xl border p-3 transition-colors",
        selected ? "border-primary/60 bg-primary/5" : "hover:bg-accent/30"
      )}
    >
      <div className="flex min-w-0 items-start gap-3">
        <div className="bg-muted flex size-9 shrink-0 items-center justify-center rounded-lg">
          {task.kind === "extract" ? (
            <FileArchive className="size-4" />
          ) : (
            <Archive className="size-4" />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              aria-pressed={selected}
              aria-label={t("archive.tasks.selectTask", { name: task.label })}
              title={task.label}
              className="focus-visible:outline-foreground h-auto max-w-full min-w-0 justify-start gap-1 px-1 py-0.5 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2"
              onClick={(event) => {
                stop(event);
                onSelect(selected ? null : task.id);
              }}
            >
              {selected ? (
                <SquareCheck aria-hidden="true" className="size-3.5 shrink-0" />
              ) : (
                <Square aria-hidden="true" className="size-3.5 shrink-0" />
              )}
              <span className="min-w-0 truncate">{task.label}</span>
            </Button>
            <Badge variant="outline">{t(`archive.tasks.kind.${task.kind}`)}</Badge>
            <Badge variant="outline" className="text-foreground">
              <StatusIcon
                aria-hidden="true"
                className={cn(running && "motion-safe:animate-spin")}
              />
              {statusLabel}
            </Badge>
            {task.depth > 0 && (
              <Badge variant="outline">{t("archive.tasks.depth", { depth: task.depth })}</Badge>
            )}
          </div>
          <p className="text-muted-foreground truncate text-xs" title={task.inputs.join("\n")}>
            {task.inputs.join("  ·  ")}
          </p>
        </div>
      </div>

      <div
        role="progressbar"
        aria-label={t("archive.tasks.progressLabel", { name: task.label })}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={progressValue}
        aria-valuetext={t("archive.tasks.progressValue", {
          status: statusLabel,
          value: progressValue,
        })}
        className="flex items-center gap-3"
      >
        <Progress value={progressValue} aria-hidden="true" className="h-2 flex-1" />
        <span
          aria-hidden="true"
          className="text-muted-foreground w-12 shrink-0 text-right text-xs tabular-nums"
        >
          {t("archive.tasks.progress", { value: progressValue })}
        </span>
      </div>

      <div className="bg-muted/40 flex min-w-0 flex-wrap items-center gap-2 rounded-md px-2 py-1.5 text-xs">
        <span className="text-muted-foreground shrink-0">{t("archive.tasks.destination")}</span>
        <span className="min-w-0 flex-1 truncate font-mono select-text" title={task.destination}>
          {task.destination || "—"}
        </span>
        {task.kind === "extract" && (
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={running}
            onClick={(event) => {
              stop(event);
              void chooseExtractDestination(task.id);
            }}
          >
            {t("archive.tasks.changeDestination")}
          </Button>
        )}
      </div>

      {task.status === "failed" && task.errorCode && (
        <p className="text-foreground flex items-start gap-1.5 text-xs">
          <TriangleAlert aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0 break-words">{t(`archive.errors.${task.errorCode}`)}</span>
        </p>
      )}

      {task.errorMessage && (
        <details className="text-xs" onClick={stop}>
          <summary className="text-muted-foreground flex cursor-pointer list-none items-center gap-1 font-mono [&::-webkit-details-marker]:hidden">
            <ChevronDown className="size-3" />
            {task.errorCode}
          </summary>
          <pre className="text-foreground mt-1 overflow-x-auto font-mono text-[11px] whitespace-pre-wrap">
            {task.errorMessage}
          </pre>
        </details>
      )}

      {task.needsPassword && !running && (
        <form
          className="flex flex-wrap items-center gap-2"
          onClick={stop}
          onSubmit={(event) => {
            event.preventDefault();
            const value = password.trim();
            if (!value) return;
            void setPassword(task.id, value);
            setPasswordValue("");
          }}
        >
          <p className="text-muted-foreground w-full text-xs">{t("archive.tasks.needsPassword")}</p>
          <Lock className="text-muted-foreground size-4 shrink-0" />
          <Input
            type="password"
            value={password}
            autoComplete="off"
            placeholder={t("archive.tasks.password")}
            aria-label={t("archive.tasks.password")}
            className="h-8 max-w-64"
            onChange={(event) => setPasswordValue(event.target.value)}
          />
          <Button type="submit" size="sm" disabled={password.trim().length === 0}>
            {t("archive.tasks.unlock")}
          </Button>
        </form>
      )}

      <div className="flex flex-wrap items-center gap-1">
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={(event) => {
            stop(event);
            viewLogs();
          }}
        >
          <ScrollText />
          {t("archive.tasks.viewLogs")}
        </Button>
        {task.status === "succeeded" && task.destination && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={(event) => {
              stop(event);
              setOpenError(false);
              void openPath(task.destination).catch(() => setOpenError(true));
            }}
          >
            <FolderOpen />
            {t("archive.tasks.openDestination")}
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={!canCancel}
          onClick={(event) => {
            stop(event);
            void cancel(task.id);
          }}
        >
          <Ban />
          {t("archive.tasks.cancel")}
        </Button>
        <div className="border-border ml-auto flex items-center border-l pl-1">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={!canRemove}
            onClick={(event) => {
              stop(event);
              setConfirmRemove(true);
            }}
          >
            <Trash2 />
            {t("archive.tasks.remove")}
          </Button>
        </div>
      </div>

      {openError && (
        <p className="text-foreground flex items-start gap-1.5 text-xs" role="status">
          <TriangleAlert aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0 break-words">{t("archive.tasks.openDestinationFailed")}</span>
        </p>
      )}

      <AlertDialog open={confirmRemove} onOpenChange={setConfirmRemove}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("archive.tasks.remove")}</AlertDialogTitle>
            <AlertDialogDescription>{t("archive.tasks.confirmRemove")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel autoFocus>{t("archive.tasks.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void remove(task.id)}>
              {t("archive.tasks.remove")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
