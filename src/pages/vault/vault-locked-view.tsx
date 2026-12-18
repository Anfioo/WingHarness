import { useState } from "react";
import { Lock } from "lucide-react";
import { vaultUnlock } from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ErrorNote } from "@/components/vault/error-note";
import { vaultErrorKey } from "@/components/vault/vault-error";

type VaultLockedViewProps = {
  onUnlocked: () => void;
};

/**
 * The vault while it is locked: one password field, nothing of the content.
 *
 * Unlocking here is the deliberate, interactive kind — it keeps the vault open
 * for the configured idle timeout, unlike the one-off unlock behind an action.
 * There is no reset path: the password is the only way in, and a forgotten one
 * means the saved credentials have to be entered again.
 */
export function VaultLockedView({ onUnlocked }: VaultLockedViewProps) {
  const { t } = useAppTranslation();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
            aria-describedby={error ? "vault-unlock-error" : undefined}
          />
          {error && (
            <ErrorNote id="vault-unlock-error" alert>
              {t(error)}
            </ErrorNote>
          )}
        </div>
        <Button type="submit" disabled={busy || !password}>
          {t("vault.locked.unlock")}
        </Button>
      </form>
    </div>
  );
}
