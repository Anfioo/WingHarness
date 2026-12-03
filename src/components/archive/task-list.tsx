// The archive task list: empty state, the clear-finished action and one card per
// task. Adding sources and starting or cancelling the queue live in the toolbar
// above, so this list never repeats them. Task volume stays small, so the list
// is plain rather than virtualised, and cards keep the queue's insertion order.

import { useState } from "react";
import { Eraser, Inbox } from "lucide-react";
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
import { useArchiveTasks } from "@/hooks/use-archive-tasks";
import { ArchiveTaskCard } from "./task-card";

export function ArchiveTaskList() {
  const { t } = useAppTranslation();
  const { tasks, loading, error, selectedId, select, clear } = useArchiveTasks();
  const [confirmClear, setConfirmClear] = useState(false);

  const ordered = [...tasks].sort((left, right) => left.createdAtMs - right.createdAtMs);
  const hasFinished = ordered.some(
    (task) => task.status === "succeeded" || task.status === "failed" || task.status === "cancelled"
  );

  if (loading && ordered.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden">
        {[0, 1, 2].map((index) => (
          <Skeleton key={index} className="h-24 w-full shrink-0 rounded-xl" />
        ))}
      </div>
    );
  }

  if (ordered.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 rounded-xl border border-dashed p-4 text-center sm:p-8">
        <Inbox className="text-muted-foreground size-10" strokeWidth={1.5} />
        <div className="min-w-0 space-y-1">
          <p className="font-medium">{t("archive.tasks.empty.title")}</p>
          <p className="text-muted-foreground max-w-md text-sm">
            {t("archive.tasks.empty.description")}
          </p>
        </div>
        {error && <p className="text-destructive max-w-md text-sm">{t(error)}</p>}
      </div>
    );
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
      {hasFinished && (
        <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
          <Button type="button" variant="outline" size="sm" onClick={() => setConfirmClear(true)}>
            <Eraser />
            {t("archive.tasks.clearFinished")}
          </Button>
        </div>
      )}

      {error && (
        <div className="border-destructive/40 bg-destructive/5 text-destructive rounded-md border px-3 py-2 text-sm">
          {t(error)}
        </div>
      )}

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

      <AlertDialog open={confirmClear} onOpenChange={setConfirmClear}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("archive.tasks.clearFinished")}</AlertDialogTitle>
            <AlertDialogDescription>{t("archive.tasks.confirmClear")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("archive.tasks.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void clear(true)}>
              {t("archive.tasks.clearFinished")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
