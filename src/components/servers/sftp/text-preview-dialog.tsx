// Remote text dialog: read-only view with optional in-place editing. Several
// files can sit open together, switched by a tab strip above the editor.
// Saving is delegated upward; optimistic-lock conflicts offer a reload.

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Loader2, Pencil, X } from "lucide-react";
import { serverErrorCode } from "@/commands/services/servers/types";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/overlays";
import { Button } from "@/components/ui/button";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useEditorAppearance } from "@/lib/editor/use-editor-appearance";
import { errorText, serverErrorCodeKey } from "@/lib/servers/format";
import { cn } from "@/lib/utils";
import { basename } from "./paths";
import { RemoteCodeEditor } from "./remote-code-editor";

export type TextPreviewFile = {
  path: string;
  content: string | null;
  loading: boolean;
  error: string | null;
  /** Start in edit mode as soon as the content is loaded. */
  editOnOpen: boolean;
};

export type TextPreviewDialogProps = {
  open: boolean;
  files: TextPreviewFile[];
  activePath: string | null;
  onSelectFile: (path: string) => void;
  onCloseFile: (path: string) => void;
  /** Saves the edited text; resolves once the file's content holds the saved version. */
  onSave: (path: string, content: string) => Promise<void>;
  /** Re-reads the file from the remote side, replacing its content. */
  onReload: (path: string) => Promise<void>;
  onOpenChange: (open: boolean) => void;
};

type EditState = {
  editing: boolean;
  draft: string;
  saving: boolean;
  reloading: boolean;
  saveError: unknown;
};

const IDLE_EDIT: EditState = {
  editing: false,
  draft: "",
  saving: false,
  reloading: false,
  saveError: null,
};

export function TextPreviewDialog({
  open,
  files,
  activePath,
  onSelectFile,
  onCloseFile,
  onSave,
  onReload,
  onOpenChange,
}: TextPreviewDialogProps) {
  const { t } = useAppTranslation();
  const { theme } = useEditorAppearance();
  const [edits, setEdits] = useState<Record<string, EditState>>({});
  const autoEditedRef = useRef(new Set<string>());

  const active = files.find((file) => file.path === activePath) ?? files[0] ?? null;
  const activeKey = active?.path ?? null;
  const edit = activeKey ? (edits[activeKey] ?? IDLE_EDIT) : IDLE_EDIT;

  const updateEdit = (path: string, patch: Partial<EditState>) => {
    setEdits((previous) => ({
      ...previous,
      [path]: { ...(previous[path] ?? IDLE_EDIT), ...patch },
    }));
  };

  // Closing the dialog drops every draft.
  useEffect(() => {
    if (open) return;
    autoEditedRef.current.clear();
    setEdits({});
  }, [open]);

  // Drop the per-file editing state of tabs that were closed.
  useEffect(() => {
    const openPaths = new Set(files.map((file) => file.path));
    for (const path of [...autoEditedRef.current]) {
      if (!openPaths.has(path)) autoEditedRef.current.delete(path);
    }
    setEdits((previous) => {
      const entries = Object.entries(previous).filter(([path]) => openPaths.has(path));
      return entries.length === Object.keys(previous).length
        ? previous
        : Object.fromEntries(entries);
    });
  }, [files]);

  // Right-click "Edit" opens the editor as soon as the file's text arrives.
  useEffect(() => {
    if (!open || !active || !active.editOnOpen) return;
    if (active.loading || active.error || active.content === null) return;
    if (autoEditedRef.current.has(active.path)) return;
    autoEditedRef.current.add(active.path);
    setEdits((previous) => ({
      ...previous,
      [active.path]: {
        ...(previous[active.path] ?? IDLE_EDIT),
        editing: true,
        draft: active.content ?? "",
        saveError: null,
      },
    }));
  }, [open, active]);

  if (!active) return null;

  const { loading, error, content } = active;
  const path = active.path;
  const { editing, draft, saving, reloading, saveError } = edit;
  const dirty = editing && content !== null && draft !== content;
  const conflict = serverErrorCode(saveError) === "conflict-external-change";

  const describe = (failure: unknown) => {
    const key = serverErrorCodeKey(failure);
    return key ? t(key, { defaultValue: errorText(failure) }) : errorText(failure);
  };

  const startEdit = () => {
    if (content === null || loading || error) return;
    updateEdit(path, { editing: true, draft: content, saveError: null });
  };

  const cancelEdit = () => {
    if (saving) return;
    updateEdit(path, { editing: false, draft: "", saveError: null });
  };

  const save = async () => {
    if (!editing || saving || content === null || draft === content) return;
    updateEdit(path, { saving: true, saveError: null });
    try {
      await onSave(path, draft);
      updateEdit(path, { editing: false, saving: false });
    } catch (failure) {
      updateEdit(path, { saving: false, saveError: failure });
    }
  };

  const reload = async () => {
    if (reloading || saving) return;
    updateEdit(path, { reloading: true, saveError: null });
    try {
      await onReload(path);
      updateEdit(path, { reloading: false, editing: false, draft: "" });
    } catch (failure) {
      updateEdit(path, { reloading: false, saveError: failure });
    }
  };

  const tabLabel = (target: string) => basename(target);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && files.some((file) => edits[file.path]?.saving)) return;
        onOpenChange(next);
      }}
    >
      <DialogContent className="flex max-h-[90vh] flex-col gap-3 sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle className="truncate font-mono text-sm">{basename(path)}</DialogTitle>
          <DialogDescription className="truncate font-mono text-xs">{path}</DialogDescription>
        </DialogHeader>

        {files.length > 1 && (
          <div
            role="tablist"
            className="border-border flex shrink-0 items-end gap-1 overflow-x-auto border-b pb-px"
          >
            {files.map((file) => {
              const selected = file.path === activeKey;
              const label = tabLabel(file.path);
              const closeLabel = t("servers.window.closeTab", {
                name: label,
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
                    {label}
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

        {loading ? (
          <div className="text-muted-foreground flex h-40 items-center justify-center">
            <Loader2 className="size-5 animate-spin" />
          </div>
        ) : error ? (
          <p className="border-destructive/30 bg-destructive/5 text-foreground rounded-md border px-2.5 py-2 text-xs break-words">
            {error}
          </p>
        ) : (
          <div className="border-border flex h-[58vh] min-h-0 flex-col overflow-hidden rounded-md border">
            <RemoteCodeEditor
              value={editing ? draft : (content ?? "")}
              path={path}
              readOnly={!editing}
              theme={theme}
              ariaLabel={basename(path)}
              onChange={editing ? (next) => updateEdit(path, { draft: next }) : undefined}
              onSave={editing ? () => void save() : undefined}
            />
          </div>
        )}

        {saveError !== null && (
          <div
            role="alert"
            className="border-destructive/30 bg-destructive/5 text-foreground flex flex-wrap items-center gap-2 rounded-md border px-2.5 py-2 text-xs"
          >
            <AlertTriangle className="text-destructive size-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1 break-words">{describe(saveError)}</span>
            {conflict && (
              <Button
                size="xs"
                variant="outline"
                disabled={reloading || saving}
                onClick={() => void reload()}
              >
                {reloading ? <Loader2 className="animate-spin" /> : null}
                {t("servers.sftp.reload", { defaultValue: "Reload" })}
              </Button>
            )}
          </div>
        )}

        <DialogFooter>
          {editing ? (
            <>
              <Button variant="ghost" disabled={saving} onClick={cancelEdit}>
                {t("servers.form.cancel")}
              </Button>
              <Button disabled={!dirty || saving} onClick={() => void save()}>
                {saving ? <Loader2 className="animate-spin" /> : null}
                {t("servers.form.save")}
              </Button>
            </>
          ) : (
            <Button disabled={loading || !!error || content === null} onClick={startEdit}>
              <Pencil />
              {t("servers.sftp.edit", { defaultValue: "Edit" })}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
