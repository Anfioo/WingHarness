// The page-wide drop surface. Tauri delivers drags on the webview rather than
// on DOM elements, so the listener lives here and the children keep their own
// layout. Archives join the extraction queue; folders and other files prefill
// the compression dialog.

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { FileArchive } from "lucide-react";
import { toast } from "sonner";
import { archiveErrorKey } from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useArchiveTasks } from "@/hooks/use-archive-tasks";
import { useArchiveUi } from "@/hooks/use-archive-ui";
import { partitionArchivePaths } from "./add-toolbar";

type DropCounts = { archives: number; others: number };

export function ArchiveDropZone({ children }: { children?: ReactNode }) {
  const { t } = useAppTranslation();
  const { tasks, loading, enqueueExtract } = useArchiveTasks();
  const { openCompress, compressOpen, overlayCount } = useArchiveUi();
  const [dragging, setDragging] = useState(false);
  const [counts, setCounts] = useState<DropCounts | null>(null);
  const zoneRef = useRef<HTMLDivElement>(null);
  const hasPathsRef = useRef(false);

  const busy = loading || tasks.some((task) => task.status === "running");
  const blocked = compressOpen || overlayCount > 0;
  const busyRef = useRef(busy);
  const blockedRef = useRef(blocked);
  busyRef.current = busy;
  blockedRef.current = blocked;

  const isInsideZone = useCallback((position: { x: number; y: number } | undefined): boolean => {
    const element = zoneRef.current;
    if (!element || !position) return false;
    const scale = window.devicePixelRatio || 1;
    const rect = element.getBoundingClientRect();
    const x = position.x / scale;
    const y = position.y / scale;
    return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
  }, []);

  const resetDrag = useCallback(() => {
    hasPathsRef.current = false;
    setDragging(false);
    setCounts(null);
  }, []);

  const handleDrop = useCallback(
    async (paths: string[]) => {
      if (paths.length === 0) return;
      const { archives, others } = partitionArchivePaths(paths);
      let enqueueFailure: unknown = null;
      if (archives.length > 0) {
        // The store records a rejection as an `archive.errors.*` key.
        try {
          await enqueueExtract(archives, { kind: "sibling" });
        } catch (error) {
          enqueueFailure = error;
        }
      }
      if (others.length > 0) openCompress(others);
      // Keep the extraction rejection visible when the compression dialog
      // opens over the queue's inline error.
      if (enqueueFailure !== null && others.length > 0) {
        toast.error(t(archiveErrorKey(enqueueFailure)));
      }
    },
    [enqueueExtract, openCompress, t]
  );

  useEffect(() => {
    let unlisten: UnlistenFn | undefined;
    let cancelled = false;

    void getCurrentWebview()
      .onDragDropEvent((event) => {
        const payload = event.payload;
        switch (payload.type) {
          case "enter": {
            const { archives, others } = partitionArchivePaths(payload.paths);
            hasPathsRef.current = payload.paths.length > 0;
            setCounts({ archives: archives.length, others: others.length });
            setDragging(
              !blockedRef.current && hasPathsRef.current && isInsideZone(payload.position)
            );
            break;
          }
          case "over":
            setDragging(
              !blockedRef.current && hasPathsRef.current && isInsideZone(payload.position)
            );
            break;
          case "leave":
            resetDrag();
            break;
          case "drop": {
            const inside = isInsideZone(payload.position);
            const wasBusy = busyRef.current;
            const wasBlocked = blockedRef.current;
            resetDrag();
            if (!inside || wasBlocked) break;
            if (wasBusy) {
              if (payload.paths.length > 0) toast.error(t("archive.drop.busy"));
              break;
            }
            void handleDrop(payload.paths);
            break;
          }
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
      resetDrag();
    };
  }, [handleDrop, isInsideZone, resetDrag, t]);

  const showOverlay = dragging && !blocked;

  return (
    <div ref={zoneRef} className="relative flex min-h-0 min-w-0 flex-1 flex-col rounded-lg">
      {children}
      {showOverlay && (
        <div
          role="status"
          className="border-primary bg-background pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed px-6 text-center"
        >
          <FileArchive className="text-primary size-8" aria-hidden="true" />
          {busy ? (
            <>
              <p className="text-sm font-medium">{t("archive.drop.busy")}</p>
              <p className="text-muted-foreground text-xs">{t("archive.drop.busyHint")}</p>
            </>
          ) : (
            <>
              <p className="text-sm font-medium">{t("archive.drop.title")}</p>
              <p className="text-muted-foreground text-xs">
                {counts && counts.archives > 0 && counts.others > 0
                  ? t("archive.drop.mixed", {
                      archives: counts.archives,
                      others: counts.others,
                    })
                  : counts && counts.archives > 0
                    ? t("archive.drop.extract", { count: counts.archives })
                    : counts && counts.others > 0
                      ? t("archive.drop.compress", { count: counts.others })
                      : t("archive.drop.hint")}
              </p>
            </>
          )}
        </div>
      )}
    </div>
  );
}
