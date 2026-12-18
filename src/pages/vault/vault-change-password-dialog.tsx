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
import { ErrorNote } from "@/components/vault/error-note";
import { vaultErrorKey } from "@/components/vault/vault-error";

/** The minimum the vault accepts; the backend rejects anything shorter too. */
const MIN_PASSWORD_LENGTH = 12;

type VaultChangePasswordDialogProps = {
  open: boolean;
  /** Whether a device key exists, so the choice to keep one can be offered. */
  remembered: boolean;
  onClose: () => void;
  onChanged: () => void;
  onCloseAutoFocus?: (event: Event) => void;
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
  onCloseAutoFocus,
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
  const wrongPassword = error === "vault.error.wrongPassword";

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
      <DialogContent
        showCloseButton={false}
        className="flex max-h-[85vh] flex-col overflow-y-auto"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeader className="shrink-0">
          <DialogTitle>{t("vault.changePassword.title")}</DialogTitle>
          <DialogDescription>{t("vault.setup.warning")}</DialogDescription>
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
              <Label htmlFor="vault-change-old">{t("vault.changePassword.old")}</Label>
              <Input
                id="vault-change-old"
                type="password"
                autoComplete="current-password"
                value={current}
                onChange={(event) => setCurrent(event.target.value)}
                aria-invalid={wrongPassword || undefined}
                aria-describedby={wrongPassword ? "vault-change-old-error" : undefined}
              />
              {wrongPassword && (
                <ErrorNote id="vault-change-old-error" alert>
                  {t(error)}
                </ErrorNote>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="vault-change-new">{t("vault.changePassword.new")}</Label>
              <Input
                id="vault-change-new"
                type="password"
                autoComplete="new-password"
                value={next}
                onChange={(event) => setNext(event.target.value)}
                aria-invalid={tooShort || undefined}
                aria-describedby={tooShort ? "vault-change-new-error" : undefined}
              />
              {tooShort && (
                <ErrorNote id="vault-change-new-error">
                  {t("vault.error.invalidPassword")}
                </ErrorNote>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="vault-change-confirm">{t("vault.changePassword.confirm")}</Label>
              <Input
                id="vault-change-confirm"
                type="password"
                autoComplete="new-password"
                value={confirm}
                onChange={(event) => setConfirm(event.target.value)}
                aria-invalid={mismatch || undefined}
                aria-describedby={mismatch ? "vault-change-confirm-error" : undefined}
              />
              {mismatch && (
                <ErrorNote id="vault-change-confirm-error">{t("vault.error.mismatch")}</ErrorNote>
              )}
            </div>
            <div className="space-y-1.5">
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  className="accent-primary mt-0.5 size-4 shrink-0"
                  checked={remember}
                  onChange={(event) => setRemember(event.target.checked)}
                />
                <span>{t("vault.changePassword.remember")}</span>
              </label>
              <p className="text-muted-foreground pl-6 text-xs">{t("vault.setup.rememberHint")}</p>
            </div>
            {error && !wrongPassword && <ErrorNote alert>{t(error)}</ErrorNote>}
          </div>
          <DialogFooter className="shrink-0">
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
