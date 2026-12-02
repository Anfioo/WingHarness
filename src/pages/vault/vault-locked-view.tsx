import { useState } from "react";
import { Lock } from "lucide-react";
import { toast } from "sonner";
import { vaultChangePassword, vaultUnlock } from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { vaultErrorKey } from "@/components/vault/vault-error";

/** The minimum the vault accepts; the backend rejects anything shorter too. */
const MIN_PASSWORD_LENGTH = 12;

type VaultLockedViewProps = {
  /** Whether a derived key is stored on this device. */
  remembered: boolean;
  onUnlocked: () => void;
};

/**
 * The vault while it is locked: one password field, nothing of the content.
 *
 * Unlocking here is the deliberate, interactive kind — it keeps the vault open
 * for the configured idle timeout, unlike the one-off unlock behind an action.
 * Forgetting the password can only be answered by the device key; without one
 * the vault is gone, and the view says so instead of offering a reset.
 */
export function VaultLockedView({ remembered, onUnlocked }: VaultLockedViewProps) {
  const { t } = useAppTranslation();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [resetting, setResetting] = useState(false);
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [remember, setRemember] = useState(remembered);
  const [resetBusy, setResetBusy] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await vaultUnlock(password, false);
      setPassword("");
      onUnlocked();
    } catch (failure) {
      setError(vaultErrorKey(failure));
    } finally {
      setBusy(false);
    }
  };

  const tooShort = next.length > 0 && next.length < MIN_PASSWORD_LENGTH;
  const mismatch = confirm.length > 0 && confirm !== next;
  const resetReady = next.length >= MIN_PASSWORD_LENGTH && confirm === next;

  const reset = async () => {
    setResetBusy(true);
    setResetError(null);
    try {
      // An empty old password asks the backend to use the device key.
      await vaultChangePassword("", next, remember);
      toast.success(t("vault.changePassword.success"));
      setNext("");
      setConfirm("");
      setResetting(false);
      onUnlocked();
    } catch (failure) {
      setResetError(vaultErrorKey(failure));
    } finally {
      setResetBusy(false);
    }
  };

  return (
    <div className="m-auto w-full max-w-md rounded-lg border p-5">
      <div className="flex items-center gap-2">
        <Lock className="text-muted-foreground size-4" />
        <h2 className="text-base font-semibold">{t("vault.locked.title")}</h2>
      </div>
      <p className="text-muted-foreground mt-1 text-sm">{t("vault.locked.description")}</p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
        className="mt-4 space-y-4"
      >
        <div className="space-y-2">
          <Label htmlFor="vault-unlock-password">{t("vault.locked.password")}</Label>
          <Input
            id="vault-unlock-password"
            autoFocus
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            aria-invalid={error ? true : undefined}
          />
          {error && <p className="text-destructive text-sm">{t(error)}</p>}
        </div>
        <Button type="submit" disabled={busy || !password}>
          {t("vault.locked.unlock")}
        </Button>
      </form>

      <Button
        type="button"
        variant="link"
        size="sm"
        className="mt-2 h-auto px-0"
        onClick={() => setResetting((current) => !current)}
      >
        {t("vault.locked.forgot")}
      </Button>

      {resetting && !remembered && (
        <p className="text-muted-foreground mt-2 text-sm">{t("vault.setup.warning")}</p>
      )}

      {resetting && remembered && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void reset();
          }}
          className="mt-3 space-y-4 border-t pt-4"
        >
          <div className="space-y-2">
            <Label htmlFor="vault-reset-password">{t("vault.changePassword.new")}</Label>
            <Input
              id="vault-reset-password"
              type="password"
              autoComplete="new-password"
              value={next}
              onChange={(event) => setNext(event.target.value)}
              aria-invalid={tooShort || resetError ? true : undefined}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="vault-reset-confirm">{t("vault.changePassword.confirm")}</Label>
            <Input
              id="vault-reset-confirm"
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
          {resetError && <p className="text-destructive text-sm">{t(resetError)}</p>}
          <Button type="submit" disabled={resetBusy || !resetReady}>
            {resetBusy ? t("vault.locked.resetting") : t("vault.changePassword.submit")}
          </Button>
        </form>
      )}
    </div>
  );
}
