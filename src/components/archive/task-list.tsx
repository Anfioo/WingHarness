// The archive task list: empty state, batch actions and one card per task.
// Task volume stays small, so the list is plain rather than virtualised, and
// cards keep the queue's insertion order.

import { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { Ban, Eraser, Inbox, Play, Plus } from "lucide-react";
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
import { useArchiveSettings } from "@/hooks/use-archive-settings";
import { useArchiveTasks } from "@/hooks/use-archive-tasks";
import { useArchiveUi } from "@/hooks/use-archive-ui";
import { isArchivePath, isArchiveToolReady } from "./add-toolbar";
import { ArchiveTaskCard } from "./task-card";

export function ArchiveTaskList() {
  const { t } = useAppTranslation();
  const { tasks, loading, error, selectedId, select, start, cancelAll, clear, enqueueExtract } =
    useArchiveTasks();
  const { tool } = useArchiveSettings();
  const { openCompress } = useArchiveUi();
  const [confirmClear, setConfirmClear] = useState(false);

  const ordered = [...tasks].sort((left, right) => left.createdAtMs - right.createdAtMs);
  const startable = ordered.filter((task) => task.status === "pending" && !task.needsPassword);
  const hasRunning = ordered.some((task) => task.status === "running");
  const hasFinished = ordered.some(
    (task) => task.status === "succeeded" || task.status === "failed" || task.status === "cancelled"
  );
  const toolReady = isArchiveToolReady(tool);

  const addFiles = async () => {
    let picked: string[] | null = null;
    try {
      picked = await open({ multiple: true });
    } catch {
      return;
    }
    if (!picked || picked.length === 0) return;
    const archives = picked.filter(isArchivePath);
    const others = picked.filter((path) => !isArchivePath(path));
    if (archives.length > 0) {
      // The store records a rejection as an `archive.errors.*` key.
      await enqueueExtract(archives, { kind: "sibling" }).catch(() => undefined);
    }
    if (others.length > 0) openCompress(others);
  };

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
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 rounded-xl border border-dashed p-8 text-center">
        <Inbox className="text-muted-foreground size-10" strokeWidth={1.5} />
        <div className="space-y-1">
          <p className="font-medium">{t("archive.tasks.empty.title")}</p>
          <p className="text-muted-foreground max-w-md text-sm">
            {t("archive.tasks.empty.description")}
          </p>
        </div>
        <Button type="button" size="sm" disabled={loading} onClick={() => void addFiles()}>
          <Plus />
          {t("archive.tasks.addFiles")}
        </Button>
        {error && <p className="text-destructive text-sm">{t(error)}</p>}
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!toolReady || startable.length === 0}
          title={!toolReady ? t("archive.errors.tool-missing") : undefined}
          onClick={() => void start(startable.map((task) => task.id))}
        >
          <Play />
          {t("archive.tasks.start")}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!hasRunning}
          onClick={() => void cancelAll()}
        >
          <Ban />
          {t("archive.tasks.cancelAll")}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!hasFinished}
          onClick={() => setConfirmClear(true)}
        >
          <Eraser />
          {t("archive.tasks.clearFinished")}
        </Button>
      </div>

      {error && (
        <div className="border-destructive/40 bg-destructive/5 text-destructive rounded-md border px-3 py-2 text-sm">
          {t(error)}
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto pr-1">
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
