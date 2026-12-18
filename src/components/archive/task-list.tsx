// The archive task list: empty state, the clear-finished action and one card per
// task. Adding sources and starting or cancelling the queue live in the toolbar
// above, so this list never repeats them. Task volume stays small, so the list
// is plain rather than virtualised, and cards keep the queue's insertion order.

import { useRef, useState } from "react";
import { Eraser, Inbox, RefreshCw, TriangleAlert } from "lucide-react";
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
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useArchiveTasks, useArchiveTaskStore } from "@/hooks/use-archive-tasks";
import { useBlockingOverlay } from "@/hooks/use-archive-ui";
import { ArchiveTaskCard } from "./task-card";

function isFinishedTask(task: { status: string }): boolean {
  return task.status === "succeeded" || task.status === "failed" || task.status === "cancelled";
}

export function ArchiveTaskList() {
  const { t } = useAppTranslation();
  const { tasks, loading, error, selectedId, select, clear, reload } = useArchiveTasks();
  const [confirmClear, setConfirmClear] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  useBlockingOverlay(confirmClear);

  const ordered = [...tasks].sort((left, right) => left.createdAtMs - right.createdAtMs);
  const finishedCounts = ordered.reduce(
    (counts, task) => {
      if (task.status === "succeeded") counts.succeeded += 1;
      else if (task.status === "failed") counts.failed += 1;
      else if (task.status === "cancelled") counts.cancelled += 1;
      return counts;
    },
    { succeeded: 0, failed: 0, cancelled: 0 }
  );
  const hasFinished =
    finishedCounts.succeeded + finishedCounts.failed + finishedCounts.cancelled > 0;

  const confirmAndClear = async () => {
    await clear(true);
    // When the clear action removes the last ended record, its trigger button
    // unmounts; move keyboard focus to the list heading instead of losing it.
    window.requestAnimationFrame(() => {
      const remaining = useArchiveTaskStore.getState().tasks;
      if (!remaining.some(isFinishedTask)) headingRef.current?.focus();
    });
  };

  const errorBlock = error ? (
    <div
      className="border-border bg-card text-foreground flex flex-wrap items-start gap-2 rounded-md border px-3 py-2 text-sm"
      role="alert"
    >
      <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0 flex-1 break-words">{t(error)}</span>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={loading}
        onClick={() => void reload()}
      >
        <RefreshCw />
        {t("archive.tasks.retry")}
      </Button>
    </div>
  ) : null;

  const content =
    loading && ordered.length === 0 ? (
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden">
        {[0, 1, 2].map((index) => (
          <Skeleton key={index} className="h-24 w-full shrink-0 rounded-xl" />
        ))}
      </div>
    ) : ordered.length === 0 ? (
      error ? (
        <div className="flex min-h-0 flex-1 flex-col justify-center">{errorBlock}</div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 rounded-xl border border-dashed p-4 text-center sm:p-8">
          <Inbox className="text-muted-foreground size-10" strokeWidth={1.5} />
          <div className="min-w-0 space-y-1">
            <p className="font-medium">{t("archive.tasks.empty.title")}</p>
            <p className="text-muted-foreground max-w-md text-sm">
              {t("archive.tasks.empty.description")}
            </p>
          </div>
        </div>
      )
    ) : (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
        {errorBlock}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-y-auto pr-1">
          {ordered.map((task) => (
            <ArchiveTaskCard
              key={task.id}
              task={task}
              selected={selectedId === task.id}
              onSelect={select}
            />
          ))}
        </div>
      </div>
    );

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h2
          ref={headingRef}
          tabIndex={-1}
          className="text-foreground focus-visible:outline-foreground rounded-sm text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          {t("archive.tasks.listTitle")}
        </h2>
        {hasFinished && (
          <Button type="button" variant="outline" size="sm" onClick={() => setConfirmClear(true)}>
            <Eraser />
            {t("archive.tasks.clearFinished")}
          </Button>
        )}
      </div>

      {content}

      <AlertDialog open={confirmClear} onOpenChange={setConfirmClear}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("archive.tasks.clearFinished")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("archive.tasks.confirmClear", {
                succeeded: finishedCounts.succeeded,
                failed: finishedCounts.failed,
                cancelled: finishedCounts.cancelled,
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel autoFocus>{t("archive.tasks.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void confirmAndClear()}>
              {t("archive.tasks.clearFinished")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
