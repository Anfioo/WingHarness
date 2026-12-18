import { useEffect, useRef, useState } from "react";
import { useAppTranslation } from "@/hooks/use-app-translation";
import type { VaultEntryView } from "@/commands";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ErrorNote } from "@/components/vault/error-note";
import { vaultErrorKey } from "@/components/vault/vault-error";

type VaultEntryDialogProps = {
  entry: VaultEntryView | null;
  /** The current plaintext, prefilled so editing does not lose it. */
  value: string;
  open: boolean;
  onSave: (patch: { label: string; username: string | null; value: string }) => Promise<void>;
  onClose: () => void;
  onCloseAutoFocus?: (event: Event) => void;
};

/**
 * Edits what the change timer authorizes — label, username and the secret —
 * and leaves the identity fields (module, owner, field, kind) read-only.
 */
export function VaultEntryDialog({
  entry,
  value,
  open,
  onSave,
  onClose,
  onCloseAutoFocus,
}: VaultEntryDialogProps) {
  const { t } = useAppTranslation();
  const [label, setLabel] = useState("");
  const [username, setUsername] = useState("");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const initializedFor = useRef<string | null>(null);

  useEffect(() => {
    if (!open) {
      initializedFor.current = null;
      return;
    }
    // A list refresh hands back a new object for the same row; that must not
    // wipe what is being typed, so the form only initializes once per entry.
    if (initializedFor.current === entry?.id) return;
    initializedFor.current = entry?.id ?? null;
    setLabel(entry?.label ?? "");
    setUsername(entry?.username ?? "");
    setSecret(value);
    setError(null);
    setBusy(false);
  }, [open, entry, value]);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await onSave({ label: label.trim(), username: username.trim() || null, value: secret });
      setSecret("");
      onClose();
    } catch (failure) {
      setError(vaultErrorKey(failure));
    } finally {
      setBusy(false);
    }
  };

  const close = () => {
    setSecret("");
    onClose();
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && close()}>
      <DialogContent
        showCloseButton={false}
        className="flex max-h-[85vh] flex-col overflow-y-auto"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeader className="shrink-0">
          <DialogTitle>{t("vault.entry.edit")}</DialogTitle>
          <DialogDescription className="break-words">
            {entry
              ? `${t(`vault.module.${entry.module}`)} · ${entry.ownerId} · ${entry.field}`
              : ""}
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
          className="flex min-h-0 flex-1 flex-col gap-4"
        >
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto pr-1">
            <div className="space-y-2">
              <Label htmlFor="vault-entry-label">{t("vault.entry.name")}</Label>
              <Input
                id="vault-entry-label"
                value={label}
                onChange={(event) => setLabel(event.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="vault-entry-username">{t("vault.entry.username")}</Label>
              <Input
                id="vault-entry-username"
                value={username}
                onChange={(event) => setUsername(event.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="vault-entry-value">
                {entry ? t(`vault.kind.${entry.kind}`) : t("vault.kind.password")}
              </Label>
              <Input
                id="vault-entry-value"
                type="password"
                autoComplete="off"
                value={secret}
                onChange={(event) => setSecret(event.target.value)}
              />
            </div>
            {error && <ErrorNote alert>{t(error)}</ErrorNote>}
          </div>
          <DialogFooter className="shrink-0">
            <Button type="button" variant="outline" onClick={close} disabled={busy}>
              {t("vault.entry.cancel")}
            </Button>
            <Button type="submit" disabled={busy || !label.trim() || !secret}>
              {t("vault.entry.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
