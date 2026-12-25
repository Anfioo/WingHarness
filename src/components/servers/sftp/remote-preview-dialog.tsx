// Read-only preview for remote files the text dialog does not handle: videos,
// images, PDFs, office documents and every other kind the preview engine
// renders. The bytes travel over `server_sftp_read_bytes` and are wrapped in a
// Blob-backed PreviewFile, so the viewers never need a local path.

import { Loader2, X } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/overlays";
import Preview from "@/components/space-preview/viewers/Preview";
import { PreviewLoadingProvider } from "@/components/space-preview/viewers/PreviewLoading";
import { ViewerPreferencesProvider } from "@/components/space-preview/viewers/preferences";
import "@/components/space-preview/space-preview.css";
import { useAppTranslation } from "@/hooks/use-app-translation";
import type { PreviewFile } from "@/lib/space-preview/bridge";
import { previewDefaults } from "@/lib/space-preview/preferences";
import { cn } from "@/lib/utils";

export type RemotePreviewFile = {
  path: string;
  name: string;
  loading: boolean;
  error: string | null;
  /** The file in the shape the preview engine reads; null until loaded. */
  file: PreviewFile | null;
};

export type RemotePreviewDialogProps = {
  open: boolean;
  files: RemotePreviewFile[];
  activePath: string | null;
  onSelectFile: (path: string) => void;
  onCloseFile: (path: string) => void;
  onOpenChange: (open: boolean) => void;
};

const ignore = () => {};

export function RemotePreviewDialog({
  open,
  files,
  activePath,
  onSelectFile,
  onCloseFile,
  onOpenChange,
}: RemotePreviewDialogProps) {
  const { t } = useAppTranslation();

  const active = files.find((file) => file.path === activePath) ?? files[0] ?? null;
  if (!active) return null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[90vh] flex-col gap-3 sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle className="truncate font-mono text-sm">{active.name}</DialogTitle>
          <DialogDescription className="truncate font-mono text-xs">
            {active.path}
          </DialogDescription>
        </DialogHeader>

        {files.length > 1 && (
          <div
            role="tablist"
            className="border-border flex shrink-0 items-end gap-1 overflow-x-auto border-b pb-px"
          >
            {files.map((file) => {
              const selected = file.path === active.path;
              const closeLabel = t("servers.window.closeTab", {
                name: file.name,
                defaultValue: "Close {{name}}",
              });
              return (
                <div
                  key={file.path}
                  role="presentation"
                  className={cn(
                    "flex shrink-0 items-center gap-1 rounded-t-md border border-b-0 px-2 py-1 text-xs",
                    selected
                      ? "bg-background text-foreground border-border"
                      : "text-muted-foreground hover:text-foreground border-transparent"
                  )}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    title={file.path}
                    className="focus-visible:outline-foreground max-w-40 truncate font-mono focus-visible:outline-2 focus-visible:outline-offset-2"
                    onClick={() => onSelectFile(file.path)}
                  >
                    {file.name}
                  </button>
                  <button
                    type="button"
                    aria-label={closeLabel}
                    title={closeLabel}
                    className="text-muted-foreground hover:text-foreground focus-visible:outline-foreground rounded p-0.5 focus-visible:outline-2 focus-visible:outline-offset-2"
                    onClick={() => onCloseFile(file.path)}
                  >
                    <X className="size-3" />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {active.loading ? (
          <div className="text-muted-foreground flex h-[58vh] items-center justify-center">
            <Loader2 className="size-5 animate-spin" />
          </div>
        ) : active.error ? (
          <p className="border-destructive/30 bg-destructive/5 text-foreground rounded-md border px-2.5 py-2 text-xs break-words">
            {active.error}
          </p>
        ) : active.file ? (
          <ViewerPreferencesProvider preferences={previewDefaults} update={ignore}>
            <PreviewLoadingProvider>
              <div className="sp-preview border-border flex h-[58vh] min-h-0 w-full flex-col overflow-hidden rounded-md border">
                <div className="relative flex min-h-0 flex-1 flex-col">
                  <Preview key={active.file.id} file={active.file} mode="auto" onOpen={ignore} />
                </div>
              </div>
            </PreviewLoadingProvider>
          </ViewerPreferencesProvider>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
