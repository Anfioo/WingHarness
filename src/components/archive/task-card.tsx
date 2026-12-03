// One archive task: status, progress, nesting depth, destination, per-task
// actions and the password prompt of an encrypted archive.

import { useState, type MouseEvent } from "react";
import {
  Archive,
  Ban,
  ChevronDown,
  FileArchive,
  FolderOpen,
  Lock,
  ScrollText,
  Trash2,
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
import { useArchiveUi } from "@/hooks/use-archive-ui";
import { cn } from "@/lib/utils";

const STATUS_STYLES: Record<ArchiveTaskStatus, string> = {
  pending: "bg-muted text-muted-foreground",
  running: "bg-primary/10 text-primary",
  succeeded: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
  failed: "bg-destructive/10 text-destructive",
  cancelled: "bg-muted text-muted-foreground",
};

export interface ArchiveTaskCardProps {
  task: ArchiveTaskView;
  selected: boolean;
  onSelect: (id: string) => void;
}

export function ArchiveTaskCard({ task, selected, onSelect }: ArchiveTaskCardProps) {
  const { t } = useAppTranslation();
  const { cancel, remove, chooseExtractDestination, setPassword } = useArchiveTasks();
  const { setConsoleOpen } = useArchiveUi();
  const [password, setPasswordValue] = useState("");
  const [confirmRemove, setConfirmRemove] = useState(false);

  const running = task.status === "running";
  const canCancel = task.status === "pending" || running;
  const canRemove = !running;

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
            <span className="max-w-full truncate text-sm font-medium" title={task.label}>
              {task.label}
            </span>
            <Badge variant="secondary">{t(`archive.tasks.kind.${task.kind}`)}</Badge>
            <span
              className={cn(
                "inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium",
                STATUS_STYLES[task.status]
              )}
            >
              {t(`archive.tasks.status.${task.status}`)}
            </span>
            {task.depth > 0 && (
              <Badge variant="outline">{t("archive.tasks.depth", { depth: task.depth })}</Badge>
            )}
          </div>
          <p className="text-muted-foreground truncate text-xs" title={task.inputs.join("\n")}>
            {task.inputs.join("  ·  ")}
          </p>
        </div>
      </div>

      <div className="flex items-center gap-3">
        <Progress value={task.progress} className="h-2 flex-1" />
        <span className="text-muted-foreground w-12 shrink-0 text-right text-xs tabular-nums">
          {t("archive.tasks.progress", { value: Math.round(task.progress) })}
        </span>
      </div>

      <div className="bg-muted/40 flex min-w-0 flex-wrap items-center gap-2 rounded-md px-2 py-1.5 text-xs">
        <span className="text-muted-foreground shrink-0">{t("archive.tasks.destination")}</span>
        <span className="min-w-0 flex-1 truncate font-mono" title={task.destination}>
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
        <p className="text-destructive text-xs">{t(`archive.errors.${task.errorCode}`)}</p>
      )}

      {task.errorMessage && (
        <details className="text-xs" onClick={stop}>
          <summary className="text-muted-foreground flex cursor-pointer list-none items-center gap-1 font-mono [&::-webkit-details-marker]:hidden">
            <ChevronDown className="size-3" />
            {task.errorCode}
          </summary>
          <pre className="text-muted-foreground mt-1 overflow-x-auto font-mono text-[11px] whitespace-pre-wrap">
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
              void openPath(task.destination).catch(() => undefined);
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
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="text-muted-foreground hover:text-destructive"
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

      <AlertDialog open={confirmRemove} onOpenChange={setConfirmRemove}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("archive.tasks.remove")}</AlertDialogTitle>
            <AlertDialogDescription>{t("archive.tasks.confirmRemove")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("archive.tasks.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void remove(task.id)}>
              {t("archive.tasks.remove")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
