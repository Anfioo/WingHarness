import { useEffect, useId, useRef, useState } from "react";
import { Copy, Eye, EyeOff, Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useAppTranslation } from "@/hooks/use-app-translation";
import type { VaultEntryView, VaultSetInput } from "@/commands";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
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
import { ErrorNote } from "@/components/vault/error-note";
import { vaultErrorKey } from "@/components/vault/vault-error";
import { cn } from "@/lib/utils";
import { copySecret } from "./secret-clipboard";
import { VaultEntryDialog } from "./vault-entry-dialog";

type VaultEntryRowProps = {
  entry: VaultEntryView;
  /** Highlighted briefly when a module form asked for this entry. */
  highlighted?: boolean;
  /** Located by a module form; remains a programmatic focus target afterwards. */
  located?: boolean;
  /** The heading id of this entry's module group, for the located target. */
  groupHeadingId?: string;
  onReveal: (id: string) => Promise<string>;
  onSave: (input: VaultSetInput) => Promise<void>;
  onRemove: (id: string) => Promise<void>;
};

/**
 * One credential: what it is, its masked value, and the four actions.
 *
 * The plaintext is held in this row's state only, and only while it is shown:
 * hiding, locking (which unmounts the list), the window losing visibility or
 * the component going away all drop it. Revealing needs no password — the
 * vault window already asked once for the whole window session.
 */
export function VaultEntryRow({
  entry,
  highlighted = false,
  located = false,
  groupHeadingId,
  onReveal,
  onSave,
  onRemove,
}: VaultEntryRowProps) {
  const { t } = useAppTranslation();
  const [value, setValue] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const deleteButtonRef = useRef<HTMLButtonElement>(null);
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const labelId = useId();

  const shown = value !== null;

  // A hidden window must not keep a secret on screen for the next person.
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState !== "visible") setValue(null);
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  const show = async () => {
    try {
      setValue(await onReveal(entry.id));
    } catch (failure) {
      toast.error(t(vaultErrorKey(failure)));
    }
  };

  const copy = async (plain: string) => {
    try {
      await copySecret(plain);
      toast.success(t("vault.entry.copied"));
    } catch {
      toast.error(t("vault.entry.copyFailed"));
    }
  };

  const onCopy = async () => {
    if (value !== null) {
      await copy(value);
      return;
    }
    try {
      await copy(await onReveal(entry.id));
    } catch (failure) {
      toast.error(t(vaultErrorKey(failure)));
    }
  };

  const save = async (patch: { label: string; username: string | null; value: string }) => {
    await onSave({
      id: entry.id,
      module: entry.module,
      ownerId: entry.ownerId,
      field: entry.field,
      kind: entry.kind,
      label: patch.label,
      username: patch.username,
      value: patch.value,
    });
    setValue(patch.value);
  };

  const remove = async () => {
    setRemoving(true);
    setDeleteError(null);
    try {
      await onRemove(entry.id);
      setValue(null);
      setConfirming(false);
    } catch (failure) {
      setDeleteError(vaultErrorKey(failure));
    } finally {
      setRemoving(false);
    }
  };

  const time = new Date(entry.updatedAt).toLocaleString();
  const targetable = highlighted || located;
  const labelledBy = targetable ? [groupHeadingId, labelId].filter(Boolean).join(" ") : undefined;

  return (
    <div
      data-vault-entry={entry.id}
      role={targetable ? "group" : undefined}
      tabIndex={targetable ? -1 : undefined}
      aria-labelledby={labelledBy}
      className={cn(
        "flex items-start gap-3 px-3 py-2 transition-colors",
        "focus:outline-foreground focus:outline-2 focus:-outline-offset-2 focus:outline-solid",
        "focus-visible:outline-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid",
        highlighted && "bg-primary/5 shadow-[inset_3px_0_0_var(--primary)]"
      )}
    >
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span id={labelId} className="min-w-0 text-sm font-medium break-words">
            {entry.label}
          </span>
          <Badge variant="outline" className="shrink-0">
            {t(`vault.field.${entry.kind}`)}
          </Badge>
        </div>
        <div className="text-muted-foreground flex min-w-0 flex-wrap gap-x-3 gap-y-1 text-xs">
          <span className="max-w-full min-w-0 break-all">
            {t("vault.list.owner")}: {entry.ownerId}
          </span>
          <span className="max-w-full font-mono break-all">{entry.field}</span>
          {entry.username && <span className="max-w-full min-w-0 break-all">{entry.username}</span>}
          <span className="max-w-full break-all tabular-nums">
            {t("vault.list.updatedAt", { time })}
          </span>
        </div>
        <p className="font-mono text-sm break-all whitespace-pre-wrap">
          {shown ? value : entry.maskedValue}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {shown ? (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("vault.entry.hide")}
            title={t("vault.entry.hide")}
            onClick={() => setValue(null)}
          >
            <EyeOff />
          </Button>
        ) : (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("vault.entry.reveal")}
            title={t("vault.entry.reveal")}
            onClick={() => void show()}
          >
            <Eye />
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t("vault.entry.copy")}
          title={t("vault.entry.copy")}
          onClick={() => void onCopy()}
        >
          <Copy />
        </Button>
        <Button
          ref={editButtonRef}
          variant="ghost"
          size="icon-sm"
          aria-label={t("vault.entry.edit")}
          title={t("vault.entry.edit")}
          disabled={!shown}
          aria-describedby={!shown ? "vault-list-action-hint" : undefined}
          onClick={() => setEditing(true)}
        >
          <Pencil />
        </Button>
        <Button
          ref={deleteButtonRef}
          variant="ghost"
          size="icon-sm"
          aria-label={t("vault.entry.delete")}
          title={t("vault.entry.delete")}
          disabled={!shown}
          aria-describedby={!shown ? "vault-list-action-hint" : undefined}
          onClick={() => {
            setDeleteError(null);
            setConfirming(true);
          }}
        >
          <Trash2 />
        </Button>
      </div>

      <VaultEntryDialog
        open={editing}
        entry={entry}
        value={value ?? ""}
        onSave={save}
        onClose={() => setEditing(false)}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (editButtonRef.current?.isConnected) editButtonRef.current.focus();
        }}
      />

      <AlertDialog
        open={confirming}
        onOpenChange={(next) => {
          if (removing) return;
          setConfirming(next);
          if (!next) setDeleteError(null);
        }}
      >
        <AlertDialogContent
          className="flex max-h-[85vh] flex-col"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (deleteButtonRef.current?.isConnected) {
              deleteButtonRef.current.focus();
              return;
            }
            document.getElementById("vault-search")?.focus();
          }}
        >
          <AlertDialogHeader className="shrink-0">
            <AlertDialogTitle>{t("vault.entry.delete")}</AlertDialogTitle>
          </AlertDialogHeader>
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
            <AlertDialogDescription>{t("vault.entry.deleteConfirm")}</AlertDialogDescription>
            <div className="border-border bg-muted/40 min-w-0 space-y-0.5 rounded-md border px-3 py-2 text-sm">
              <p className="min-w-0 font-medium break-words">{entry.label}</p>
              <p className="text-muted-foreground text-xs">
                {t(`vault.module.${entry.module}`)} · {t(`vault.field.${entry.kind}`)}
              </p>
            </div>
            {deleteError && <ErrorNote alert>{t(deleteError)}</ErrorNote>}
          </div>
          <AlertDialogFooter className="shrink-0">
            <AlertDialogCancel disabled={removing}>{t("vault.entry.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: "destructive" })}
              disabled={removing}
              onClick={(event) => {
                event.preventDefault();
                void remove();
              }}
            >
              {removing ? t("vault.entry.deleting") : t("vault.entry.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
