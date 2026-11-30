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
import { copySecret } from "./secret-clipboard";
import { VaultEntryDialog } from "./vault-entry-dialog";
import { VaultRevealDialog } from "./vault-reveal-dialog";

/** How long a successful reveal authorizes copy, edit and delete. */
const AUTHORIZATION_MS = 120_000;

type VaultEntryRowProps = {
  entry: VaultEntryView;
  onReveal: (id: string, password: string) => Promise<string>;
  onSave: (input: VaultSetInput, password: string | null) => Promise<void>;
  onRemove: (id: string, password: string | null) => Promise<void>;
};

/**
 * One credential: what it is, its masked value, and the four actions.
 *
 * The plaintext is held in this row's state only, and only while it is shown:
 * hiding, locking (which unmounts the list), the window losing visibility or
 * the component going away all drop it.
 */
export function VaultEntryRow({ entry, onReveal, onSave, onRemove }: VaultEntryRowProps) {
  const { t } = useAppTranslation();
  const [value, setValue] = useState<string | null>(null);
  const [authorizedUntil, setAuthorizedUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [prompt, setPrompt] = useState<"show" | "copy" | null>(null);
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [removing, setRemoving] = useState(false);

  const authorized = authorizedUntil > now;
  const shown = value !== null;

  // While a reveal still authorizes an action, keep the deadline honest so the
  // edit and delete buttons turn off when it passes.
  useEffect(() => {
    if (!authorized) return;
    const timer = window.setInterval(() => setNow(Date.now()), 10_000);
    return () => window.clearInterval(timer);
  }, [authorized]);

  // A hidden window must not keep a secret on screen for the next person.
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState !== "visible") setValue(null);
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  const rememberAuthorization = () => {
    setNow(Date.now());
    setAuthorizedUntil(Date.now() + AUTHORIZATION_MS);
  };

  const reveal = async (password: string) => {
    const plain = await onReveal(entry.id, password);
    rememberAuthorization();
    return plain;
  };

  const copy = async (plain: string) => {
    try {
      await copySecret(plain);
      toast.success(t("vault.entry.copied"));
    } catch {
      toast.error(t("vault.entry.copyFailed"));
    }
  };

  const onCopy = () => {
    if (value !== null) {
      void copy(value);
      return;
    }
    setPrompt("copy");
  };

  const save = async (patch: { label: string; username: string | null; value: string }) => {
    await onSave(
      {
        id: entry.id,
        module: entry.module,
        ownerId: entry.ownerId,
        field: entry.field,
        kind: entry.kind,
        label: patch.label,
        username: patch.username,
        value: patch.value,
      },
      null
    );
    setValue(patch.value);
    rememberAuthorization();
  };

  const remove = async () => {
    setRemoving(true);
    try {
      await onRemove(entry.id, null);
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
    <div className="flex items-start gap-3 rounded-md border px-3 py-2">
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate text-sm font-medium">{entry.label}</span>
          <Badge variant="outline">{t(`vault.field.${entry.kind}`)}</Badge>
        </div>
        <div className="text-muted-foreground flex flex-wrap gap-x-3 gap-y-1 text-xs">
          <span>
            {t("vault.list.owner")}: {entry.ownerId}
          </span>
          <span className="font-mono">{entry.field}</span>
          {entry.username && <span>{entry.username}</span>}
          <span>{t("vault.list.updatedAt", { time })}</span>
        </div>
        <p className="truncate font-mono text-sm break-all">{shown ? value : entry.maskedValue}</p>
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
            onClick={() => setPrompt("show")}
          >
            <Eye />
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t("vault.entry.copy")}
          title={t("vault.entry.copy")}
          onClick={onCopy}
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
          disabled={!authorized}
          onClick={() => setConfirming(true)}
        >
          <Trash2 className="text-destructive" />
        </Button>
      </div>

      <VaultRevealDialog
        open={prompt !== null}
        label={entry.label}
        onReveal={reveal}
        onCancel={() => setPrompt(null)}
        onRevealed={(plain) => {
          const intent = prompt;
          setPrompt(null);
          if (intent === "copy") {
            void copy(plain);
            return;
          }
          setValue(plain);
        }}
      />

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
