import { useState } from "react";
import { vaultInit } from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { vaultErrorKey } from "@/components/vault/vault-error";

/** The minimum the vault accepts; the backend rejects anything shorter too. */
const MIN_PASSWORD_LENGTH = 12;

type VaultSetupFormProps = {
  onCreated: () => void;
};

/**
 * Creating the vault: the password, its confirmation and the device key.
 *
 * The password is only in this form's state and is dropped on success or
 * failure alike.
 */
export function VaultSetupForm({ onCreated }: VaultSetupFormProps) {
  const { t } = useAppTranslation();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const tooShort = password.length > 0 && password.length < MIN_PASSWORD_LENGTH;
  const mismatch = confirm.length > 0 && confirm !== password;
  const ready = password.length >= MIN_PASSWORD_LENGTH && confirm === password;

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await vaultInit(password, remember);
      setPassword("");
      setConfirm("");
      onCreated();
    } catch (failure) {
      setError(vaultErrorKey(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="m-auto w-full max-w-lg rounded-lg border p-5">
      <div className="space-y-1">
        <h2 className="text-base font-semibold">{t("vault.setup.title")}</h2>
        <p className="text-muted-foreground text-sm">{t("vault.setup.description")}</p>
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
        className="mt-4 space-y-4"
      >
        <div className="space-y-2">
          <Label htmlFor="vault-setup-password">{t("vault.setup.password")}</Label>
          <Input
            id="vault-setup-password"
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            aria-invalid={tooShort || error ? true : undefined}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="vault-setup-confirm">{t("vault.setup.confirm")}</Label>
          <Input
            id="vault-setup-confirm"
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
          {t("vault.setup.remember")}
        </label>
        <p className="text-muted-foreground text-xs">{t("vault.setup.warning")}</p>
        {tooShort && <p className="text-destructive text-sm">{t("vault.error.invalidPassword")}</p>}
        {mismatch && <p className="text-destructive text-sm">{t("vault.error.mismatch")}</p>}
        {error && <p className="text-destructive text-sm">{t(error)}</p>}
        <Button type="submit" disabled={busy || !ready}>
          {t("vault.setup.submit")}
        </Button>
      </form>
    </div>
  );
}
