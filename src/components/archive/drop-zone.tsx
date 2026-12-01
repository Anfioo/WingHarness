// The page-wide drop surface. Tauri delivers drags on the webview rather than
// on DOM elements, so the listener lives here and the children keep their own
// layout. Archives join the extraction queue; folders and other files prefill
// the compression dialog.

import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { FileArchive } from "lucide-react";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useArchiveTasks } from "@/hooks/use-archive-tasks";
import { useArchiveUi } from "@/hooks/use-archive-ui";
import { cn } from "@/lib/utils";
import { isArchivePath } from "./add-toolbar";

export function ArchiveDropZone({ children }: { children?: ReactNode }) {
  const { t } = useAppTranslation();
  const { enqueueExtract } = useArchiveTasks();
  const { openCompress } = useArchiveUi();
  const [dragging, setDragging] = useState(false);

  const handleDrop = useCallback(
    async (paths: string[]) => {
      if (paths.length === 0) return;
      const archives = paths.filter(isArchivePath);
      const others = paths.filter((path) => !isArchivePath(path));
      if (archives.length > 0) {
        // The store records a rejection as an `archive.errors.*` key.
        await enqueueExtract(archives, { kind: "sibling" }).catch(() => undefined);
      }
      if (others.length > 0) openCompress(others);
    },
    [enqueueExtract, openCompress]
  );

  useEffect(() => {
    let unlisten: UnlistenFn | undefined;
    let cancelled = false;

    void getCurrentWebview()
      .onDragDropEvent((event) => {
        const payload = event.payload;
        switch (payload.type) {
          case "enter":
          case "over":
            setDragging(true);
            break;
          case "leave":
            setDragging(false);
            break;
          case "drop":
            setDragging(false);
            void handleDrop(payload.paths);
            break;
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
  }, [handleDrop]);

  return (
    <div
      className={cn(
        "relative flex min-h-0 min-w-0 flex-1 flex-col rounded-lg transition-shadow",
        dragging && "ring-primary ring-2"
      )}
    >
      {children}
      {dragging && (
        <div className="border-primary bg-background/80 pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed backdrop-blur-sm">
          <FileArchive className="text-primary size-8" />
          <p className="max-w-md px-6 text-center text-sm">
            {t("archive.tasks.empty.description")}
          </p>
        </div>
      )}
    </div>
  );
}
