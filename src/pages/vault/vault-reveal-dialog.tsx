import { useEffect, useState } from "react";
import { useAppTranslation } from "@/hooks/use-app-translation";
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
import { vaultErrorKey } from "@/components/vault/vault-error";

type VaultRevealDialogProps = {
  open: boolean;
  /** The entry being revealed, for the password dialog's title. */
  label: string | null;
  /** Asks the vault for the plaintext; rejects with a vault error. */
  onReveal: (password: string) => Promise<string>;
  onRevealed: (value: string) => void;
  onCancel: () => void;
};

/**
 * The password prompt in front of `vault_reveal`.
 *
 * The password lives in this dialog's own state and is dropped when the dialog
 * closes, whether it succeeded or not; the revealed value is handed straight to
 * the caller's component state and never stored anywhere else.
 */
export function VaultRevealDialog({
  open,
  label,
  onReveal,
  onRevealed,
  onCancel,
}: VaultRevealDialogProps) {
  const { t } = useAppTranslation();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setPassword("");
      setError(null);
      setBusy(false);
    }
  }, [open]);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const value = await onReveal(password);
      onRevealed(value);
    } catch (failure) {
      setError(vaultErrorKey(failure));
    } finally {
      setBusy(false);
      setPassword("");
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && onCancel()}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{t("vault.entry.reveal")}</DialogTitle>
          <DialogDescription>
            {label ? `${label} — ${t("vault.locked.description")}` : t("vault.locked.description")}
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
          className="space-y-4"
        >
          <div className="space-y-2">
            <Label htmlFor="vault-reveal-password">{t("vault.locked.password")}</Label>
            <Input
              id="vault-reveal-password"
              autoFocus
              type="password"
              autoComplete="off"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              aria-invalid={error ? true : undefined}
            />
            {error && <p className="text-destructive text-sm">{t(error)}</p>}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>
              {t("vault.entry.cancel")}
            </Button>
            <Button type="submit" disabled={busy || !password}>
              {t("vault.entry.reveal")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
