import { useEffect, useState } from "react";
import { Copy, Eye, EyeOff, Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useAppTranslation } from "@/hooks/use-app-translation";
import type { VaultEntryView, VaultSetInput } from "@/commands";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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
import { vaultErrorKey } from "@/components/vault/vault-error";
import { cn } from "@/lib/utils";
import { copySecret } from "./secret-clipboard";
import { VaultEntryDialog } from "./vault-entry-dialog";

type VaultEntryRowProps = {
  entry: VaultEntryView;
  /** Highlighted briefly when a module form asked for this entry. */
  highlighted?: boolean;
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
  onReveal,
  onSave,
  onRemove,
}: VaultEntryRowProps) {
  const { t } = useAppTranslation();
  const [value, setValue] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [removing, setRemoving] = useState(false);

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
    try {
      await onRemove(entry.id);
      setValue(null);
      setConfirming(false);
    } catch (failure) {
      toast.error(t(vaultErrorKey(failure)));
    } finally {
      setRemoving(false);
    }
  };

  const time = new Date(entry.updatedAt).toLocaleString();

  return (
    <div
      data-vault-entry={entry.id}
      className={cn(
        "flex items-start gap-3 rounded-md border px-3 py-2 transition-shadow",
        highlighted && "ring-primary ring-offset-background ring-2 ring-offset-2"
      )}
    >
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="max-w-full min-w-0 truncate text-sm font-medium">{entry.label}</span>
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
          <span className="max-w-full break-all">{t("vault.list.updatedAt", { time })}</span>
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
          variant="ghost"
          size="icon-sm"
          aria-label={t("vault.entry.edit")}
          title={t("vault.entry.edit")}
          disabled={!shown}
          onClick={() => setEditing(true)}
        >
          <Pencil />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t("vault.entry.delete")}
          title={t("vault.entry.delete")}
          disabled={!shown}
          onClick={() => setConfirming(true)}
        >
          <Trash2 className="text-destructive" />
        </Button>
      </div>

      <VaultEntryDialog
        open={editing}
        entry={entry}
        value={value ?? ""}
        onSave={save}
        onClose={() => setEditing(false)}
      />

      <AlertDialog open={confirming} onOpenChange={(next) => !removing && setConfirming(next)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("vault.entry.delete")}</AlertDialogTitle>
            <AlertDialogDescription>{t("vault.entry.deleteConfirm")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={removing}>{t("vault.entry.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              disabled={removing}
              onClick={(event) => {
                event.preventDefault();
                void remove();
              }}
            >
              {t("vault.entry.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
