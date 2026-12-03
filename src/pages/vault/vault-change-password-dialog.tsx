import { useEffect, useState } from "react";
import { toast } from "sonner";
import { vaultChangePassword } from "@/commands";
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

/** The minimum the vault accepts; the backend rejects anything shorter too. */
const MIN_PASSWORD_LENGTH = 12;

type VaultChangePasswordDialogProps = {
  open: boolean;
  /** Whether a device key exists, so the choice to keep one can be offered. */
  remembered: boolean;
  onClose: () => void;
  onChanged: () => void;
};

/**
 * Changing the vault password: the current one, the new one twice, and whether
 * this device keeps a derived key afterwards. Every entry is re-encrypted by
 * the command; the page only refreshes its status.
 */
export function VaultChangePasswordDialog({
  open,
  remembered,
  onClose,
  onChanged,
}: VaultChangePasswordDialogProps) {
  const { t } = useAppTranslation();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [remember, setRemember] = useState(remembered);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setCurrent("");
    setNext("");
    setConfirm("");
    setRemember(remembered);
    setError(null);
    setBusy(false);
  }, [open, remembered]);

  const tooShort = next.length > 0 && next.length < MIN_PASSWORD_LENGTH;
  const mismatch = confirm.length > 0 && confirm !== next;
  const ready = current.length > 0 && next.length >= MIN_PASSWORD_LENGTH && confirm === next;

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await vaultChangePassword(current, next, remember);
      toast.success(t("vault.changePassword.success"));
      setCurrent("");
      setNext("");
      setConfirm("");
      onChanged();
      onClose();
    } catch (failure) {
      setError(vaultErrorKey(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(value) => !value && !busy && onClose()}>
      <DialogContent className="max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("vault.changePassword.title")}</DialogTitle>
          <DialogDescription>{t("vault.setup.warning")}</DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
          className="space-y-4"
        >
          <div className="space-y-2">
            <Label htmlFor="vault-change-old">{t("vault.changePassword.old")}</Label>
            <Input
              id="vault-change-old"
              autoFocus
              type="password"
              autoComplete="current-password"
              value={current}
              onChange={(event) => setCurrent(event.target.value)}
              aria-invalid={error ? true : undefined}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="vault-change-new">{t("vault.changePassword.new")}</Label>
            <Input
              id="vault-change-new"
              type="password"
              autoComplete="new-password"
              value={next}
              onChange={(event) => setNext(event.target.value)}
              aria-invalid={tooShort || error ? true : undefined}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="vault-change-confirm">{t("vault.changePassword.confirm")}</Label>
            <Input
              id="vault-change-confirm"
              type="password"
              autoComplete="new-password"
              value={confirm}
              onChange={(event) => setConfirm(event.target.value)}
              aria-invalid={mismatch ? true : undefined}
            />
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="accent-primary size-4"
              checked={remember}
              onChange={(event) => setRemember(event.target.checked)}
            />
            {t("vault.changePassword.remember")}
          </label>
          {tooShort && (
            <p className="text-destructive text-sm">{t("vault.error.invalidPassword")}</p>
          )}
          {mismatch && <p className="text-destructive text-sm">{t("vault.error.mismatch")}</p>}
          {error && <p className="text-destructive text-sm">{t(error)}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              {t("vault.entry.cancel")}
            </Button>
            <Button type="submit" disabled={busy || !ready}>
              {t("vault.changePassword.submit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
