// Remote text dialog: read-only view with optional in-place editing.
// Saving is delegated upward; optimistic-lock conflicts offer a reload.

import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Loader2, Pencil } from "lucide-react";
import { serverErrorCode } from "@/commands/services/servers/types";
import { CodeEditor } from "@/components/code-editor";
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
import { languageOf } from "@/lib/git-core/highlight";
import { errorText, serverErrorCodeKey } from "@/lib/servers/format";
import { basename } from "./paths";

export type TextPreviewDialogProps = {
  open: boolean;
  path: string;
  content: string | null;
  loading: boolean;
  error: string | null;
  /** Start in edit mode as soon as the content is loaded. */
  editOnOpen?: boolean;
  /** Saves the edited text; resolves once the content prop holds the saved version. */
  onSave: (content: string) => Promise<void>;
  /** Re-reads the file from the remote side, replacing the content prop. */
  onReload: () => Promise<void>;
  onOpenChange: (open: boolean) => void;
};

export function TextPreviewDialog({
  open,
  path,
  content,
  loading,
  error,
  editOnOpen = false,
  onSave,
  onReload,
  onOpenChange,
}: TextPreviewDialogProps) {
  const { t } = useAppTranslation();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [saveError, setSaveError] = useState<unknown>(null);
  const autoEditRef = useRef(false);

  const language = useMemo(() => languageOf(path), [path]);
  const dirty = editing && content !== null && draft !== content;
  const conflict = serverErrorCode(saveError) === "conflict-external-change";

  useEffect(() => {
    if (open) return;
    autoEditRef.current = false;
    setEditing(false);
    setDraft("");
    setSaveError(null);
    setSaving(false);
    setReloading(false);
  }, [open]);

  useEffect(() => {
    autoEditRef.current = false;
    setEditing(false);
    setDraft("");
    setSaveError(null);
    setSaving(false);
    setReloading(false);
  }, [path]);

  useEffect(() => {
    if (!open || !editOnOpen || autoEditRef.current) return;
    if (loading || error || content === null) return;
    autoEditRef.current = true;
    setDraft(content);
    setSaveError(null);
    setEditing(true);
  }, [open, editOnOpen, loading, error, content]);

  const describe = (failure: unknown) => {
    const key = serverErrorCodeKey(failure);
    return key ? t(key, { defaultValue: errorText(failure) }) : errorText(failure);
  };

  const startEdit = () => {
    if (content === null || loading || error) return;
    setDraft(content);
    setSaveError(null);
    setEditing(true);
  };

  const cancelEdit = () => {
    if (saving) return;
    setEditing(false);
    setDraft("");
    setSaveError(null);
  };

  const save = async () => {
    if (!editing || saving || content === null || draft === content) return;
    setSaving(true);
    setSaveError(null);
    try {
      await onSave(draft);
      setEditing(false);
    } catch (failure) {
      setSaveError(failure);
    } finally {
      setSaving(false);
    }
  };

  const reload = async () => {
    if (reloading || saving) return;
    setReloading(true);
    setSaveError(null);
    try {
      await onReload();
      setEditing(false);
      setDraft("");
    } catch (failure) {
      setSaveError(failure);
    } finally {
      setReloading(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && saving) return;
        onOpenChange(next);
      }}
    >
      <DialogContent className="flex max-h-[90vh] flex-col gap-3 sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle className="truncate font-mono text-sm">{basename(path)}</DialogTitle>
          <DialogDescription className="truncate font-mono text-xs">{path}</DialogDescription>
        </DialogHeader>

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
            <CodeEditor
              value={editing ? draft : (content ?? "")}
              language={language}
              highlight
              wrap
              readOnly={!editing}
              showFind={!editing}
              onChange={editing ? setDraft : undefined}
              onSave={editing ? () => void save() : undefined}
              ariaLabel={basename(path)}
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
