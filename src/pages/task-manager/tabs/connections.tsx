// The connections tab: TCP/UDP endpoints with their owning process, the
// filter and search bar, and the reset behind "Close connection".

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AlertCircle, StarOff, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { argusErrorKey, isArgusError, type Connection, type ProcessRow } from "@/commands";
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
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useTaskManager } from "@/hooks/use-task-manager";
import { useTaskManagerConnections } from "@/hooks/use-task-manager-connections";
import { processLabel } from "@/lib/task-manager/process-identity";
import {
  ConnectionsTable,
  type ConnectionsTableHandle,
} from "@/components/task-manager/connections-table";
import { ConnectionsToolbar } from "@/components/task-manager/connections-toolbar";
import { connectionKey } from "@/hooks/use-task-manager-connections";
import { openSettingsSection } from "@/lib/window";

type PendingKill = { pid: number; createTime: number; name: string; rowKey: string };

export function ConnectionsTab() {
  const { t } = useAppTranslation();
  const page = useTaskManager();
  const manager = useTaskManagerConnections(page.activeTab === "connections");
  const [pendingKill, setPendingKill] = useState<PendingKill | null>(null);
  const tableRef = useRef<ConnectionsTableHandle>(null);
  const emptyPinnedRef = useRef<HTMLButtonElement>(null);
  const previousPinnedSize = useRef(manager.pinnedPorts.size);

  // Removing the last favorite leaves the empty state; keep focus on its action.
  useEffect(() => {
    const previous = previousPinnedSize.current;
    if (previous > 0 && manager.pinnedPorts.size === 0 && manager.filter === "pinned") {
      emptyPinnedRef.current?.focus();
    }
    previousPinnedSize.current = manager.pinnedPorts.size;
  }, [manager.pinnedPorts, manager.filter]);

  // The page hook reports a failed kill through `error` rather than rejecting,
  // so the toast helper reads the newest value after the state update lands.
  const errorRef = useRef(page.error);
  useLayoutEffect(() => {
    errorRef.current = page.error;
  }, [page.error]);

  const reveal = (connection: Connection) => {
    if (!manager.processes.has(connection.pid)) {
      toast.error(t("taskManager.connections.hints.processExited"));
      return;
    }
    page.revealProcess(connection.pid);
  };

  const requestKill = (connection: Connection, process: ProcessRow) => {
    setPendingKill({
      pid: connection.pid,
      createTime: process.createTime,
      name: processLabel(process),
      rowKey: connectionKey(connection),
    });
  };

  const confirmKill = () => {
    const target = pendingKill;
    setPendingKill(null);
    if (!target) return;
    void (async () => {
      await page.killProcess(target.pid, target.createTime);
      // Let the hook's setError (or setError(null)) commit before reading it.
      await new Promise<void>((resolve) => {
        window.setTimeout(resolve, 0);
      });
      const failure = errorRef.current;
      if (failure) toast.error(t(argusErrorKey(failure.code)));
      else toast.success(t("taskManager.toast.killDone", { name: target.name }));
      await manager.load();
    })();
  };

  const errorMessage = manager.error
    ? isArgusError(manager.error)
      ? t(argusErrorKey(manager.error.code))
      : t("taskManager.error.internal")
    : null;

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <ConnectionsToolbar
        query={manager.query}
        onQueryChange={manager.setQuery}
        filter={manager.filter}
        onFilterChange={manager.setFilter}
        onRefresh={() => void manager.load()}
        loading={manager.loading}
        stats={manager.stats}
      />

      {errorMessage && manager.connections.length > 0 && (
        <div
          role="alert"
          className="border-destructive/40 bg-destructive/5 text-foreground flex items-start gap-2 rounded-lg border px-3 py-2 text-sm"
        >
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span className="min-w-0 break-words">{errorMessage}</span>
        </div>
      )}

      {manager.loading && manager.connections.length === 0 ? (
        <div
          role="status"
          className="border-border bg-card flex min-h-0 flex-1 flex-col gap-3 rounded-xl border p-4"
        >
          <span className="sr-only">{t("taskManager.connections.empty.loading")}</span>
          {Array.from({ length: 8 }, (_, index) => (
            <Skeleton key={index} className="h-7 w-full" />
          ))}
        </div>
      ) : errorMessage && manager.connections.length === 0 ? (
        <div className="border-border bg-card flex flex-1 flex-col items-center justify-center gap-2 rounded-xl border text-center">
          <AlertCircle className="size-6" />
          <p className="text-sm font-medium">{errorMessage}</p>
          <Button variant="outline" size="sm" onClick={() => void manager.load()}>
            {t("taskManager.actions.refresh")}
          </Button>
        </div>
      ) : manager.filter === "pinned" && manager.pinnedPorts.size === 0 ? (
        <div className="border-border bg-card flex flex-1 flex-col items-center justify-center gap-2 rounded-xl border px-6 text-center">
          <StarOff className="text-muted-foreground size-6" />
          <p className="text-sm font-medium">{t("taskManager.connections.empty.pinned")}</p>
          <p className="text-muted-foreground max-w-md text-xs">
            {t("taskManager.connections.empty.pinnedHint")}
          </p>
          <Button
            ref={emptyPinnedRef}
            variant="outline"
            size="sm"
            onClick={() => void openSettingsSection("taskManager")}
          >
            {t("taskManager.connections.empty.openSettings")}
          </Button>
        </div>
      ) : manager.rows.length === 0 ? (
        <div className="border-border bg-card flex flex-1 flex-col items-center justify-center gap-2 rounded-xl border text-center">
          <p className="text-sm font-medium">
            {manager.connections.length === 0
              ? t("taskManager.connections.empty.none")
              : t("taskManager.connections.empty.noMatch")}
          </p>
          {manager.connections.length > 0 && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                manager.setQuery("");
                manager.setFilter("all");
              }}
            >
              {t("taskManager.connections.empty.clear")}
            </Button>
          )}
        </div>
      ) : (
        <ConnectionsTable
          ref={tableRef}
          rows={manager.rows}
          processes={manager.processes}
          serviceReady={manager.serviceReady}
          pinnedPorts={manager.pinnedPorts}
          onTogglePin={(port) => void manager.togglePin(port)}
          onReveal={reveal}
          onKill={requestKill}
          onClose={(connection) => void manager.close(connection)}
        />
      )}

      <AlertDialog
        open={pendingKill !== null}
        onOpenChange={(open) => {
          if (!open) {
            const key = pendingKill?.rowKey;
            setPendingKill(null);
            requestAnimationFrame(() => {
              if (key) tableRef.current?.focusRow(key);
              else tableRef.current?.focusActive();
            });
          }
        }}
      >
        <AlertDialogContent className="max-h-[calc(100dvh-2rem)] grid-rows-[minmax(0,1fr)_auto] overflow-hidden">
          <AlertDialogHeader className="min-h-0 overflow-y-auto">
            <AlertDialogTitle className="break-words">
              {t("taskManager.confirm.killTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription className="[overflow-wrap:anywhere] break-words">
              {pendingKill
                ? t("taskManager.confirm.killBody", {
                    name: pendingKill.name,
                    pid: pendingKill.pid,
                  })
                : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("taskManager.actions.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: "destructive" })}
              onClick={confirmKill}
            >
              {t("taskManager.actions.kill")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
