// The archive toolbar: add sources, compress, start, cancel everything and open
// the settings sheet. Adding archives only queues extraction; nothing is
// written to disk before a task starts, so only Start and Compress need a
// working 7-Zip.

import type { ComponentProps } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { AlertTriangle, Ban, FolderPlus, PackagePlus, Play, Plus, Settings2 } from "lucide-react";
import type { ArchiveToolStatus } from "@/commands";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useArchiveSettings } from "@/hooks/use-archive-settings";
import { useArchiveTasks } from "@/hooks/use-archive-tasks";
import { useArchiveUi } from "@/hooks/use-archive-ui";
import { openSettingsSection } from "@/lib/window";

/** Extensions the engine treats as archives when a path is dropped or picked. */
const ARCHIVE_EXTENSIONS = new Set(["zip", "7z", "rar", "tar", "gz", "tgz", "bz2", "xz"]);

/** True when the path's last segment ends in a known archive extension. */
export function isArchivePath(path: string): boolean {
  const name = path.split(/[\\/]/).pop() ?? "";
  const dot = name.lastIndexOf(".");
  return dot > 0 && ARCHIVE_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

/** True when 7-Zip was found and is new enough to run tasks. */
export function isArchiveToolReady(tool: ArchiveToolStatus | null): boolean {
  return tool !== null && tool.path !== null && tool.minimumOk;
}

/**
 * A button that explains why it is disabled. Radix tooltips do not open on
 * disabled buttons, so the trigger is a focusable wrapper.
 */
function TooltippedButton({
  reason,
  children,
  ...props
}: { reason: string | null } & ComponentProps<typeof Button>) {
  if (!reason) {
    return <Button {...props}>{children}</Button>;
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0} className="inline-flex">
          <Button {...props}>{children}</Button>
        </span>
      </TooltipTrigger>
      <TooltipContent>{reason}</TooltipContent>
    </Tooltip>
  );
}

export function ArchiveAddToolbar() {
  const { t } = useAppTranslation();
  const { tasks, loading, selectedId, enqueueExtract, start, cancelAll } = useArchiveTasks();
  const { tool } = useArchiveSettings();
  const { openCompress } = useArchiveUi();

  const running = tasks.some((task) => task.status === "running");
  const busy = loading || running;
  const selected = tasks.find((task) => task.id === selectedId) ?? null;
  const startable = tasks.filter((task) => task.status === "pending" && !task.needsPassword);
  // The selected task wins only when starting it is actually possible;
  // otherwise Start means "everything that is waiting".
  const startIds =
    selected && startable.some((task) => task.id === selected.id)
      ? [selected.id]
      : startable.map((task) => task.id);
  const toolReady = isArchiveToolReady(tool);
  const toolReason =
    tool === null || toolReady
      ? null
      : tool.path === null
        ? t("archive.errors.tool-missing")
        : t("archive.errors.tool-unavailable");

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
      // The store turns a rejection into an `archive.errors.*` key.
      await enqueueExtract(archives, { kind: "sibling" }).catch(() => undefined);
    }
    if (others.length > 0) openCompress(others);
  };

  const addFolder = async () => {
    let picked: string[] | null = null;
    try {
      picked = await open({ directory: true, multiple: true });
    } catch {
      return;
    }
    // Folders never extract on their own; they only prefill the compression
    // dialog.
    if (picked && picked.length > 0) openCompress(picked);
  };

  return (
    <TooltipProvider delayDuration={200}>
      <div className="flex min-w-0 flex-wrap items-center gap-2 pb-3">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => void addFiles()}
          >
            <Plus />
            {t("archive.tasks.addFiles")}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => void addFolder()}
          >
            <FolderPlus />
            {t("archive.tasks.addFolder")}
          </Button>

          <TooltippedButton
            type="button"
            variant="outline"
            size="sm"
            reason={toolReason}
            disabled={loading || !toolReady}
            onClick={() => openCompress(selected?.inputs ?? [])}
          >
            <PackagePlus />
            {t("archive.compress.title")}
          </TooltippedButton>

          <TooltippedButton
            type="button"
            size="sm"
            reason={toolReason}
            disabled={loading || !toolReady || startIds.length === 0}
            onClick={() => void start(startIds)}
          >
            <Play />
            {t("archive.tasks.start")}
          </TooltippedButton>

          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={loading || !running}
            onClick={() => void cancelAll()}
          >
            <Ban />
            {t("archive.tasks.cancelAll")}
          </Button>
        </div>

        <div className="flex max-w-full min-w-0 flex-wrap items-center gap-2 sm:ml-auto">
          {tool !== null && !toolReady && (
            <Badge variant="outline" className="text-destructive border-destructive/40 gap-1">
              <AlertTriangle />
              {tool.path === null
                ? t("archive.tool.missing")
                : t("archive.tool.version", { version: tool.version ?? "—" })}
            </Badge>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t("archive.settings.title")}
            title={t("archive.settings.title")}
            onClick={() => void openSettingsSection("archive")}
          >
            <Settings2 />
          </Button>
        </div>
      </div>
    </TooltipProvider>
  );
}
