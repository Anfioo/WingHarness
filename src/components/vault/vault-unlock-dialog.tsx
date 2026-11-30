import { useEffect, useState } from "react";
import { vaultStatus } from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useVaultUnlockState } from "@/hooks/use-vault-unlock";
import { openVaultWindow } from "@/lib/vault-window";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { vaultErrorKeyFromCode } from "@/components/vault/vault-error";

/**
 * The unlock prompt a module page raises when a command needs the vault.
 *
 * `requestVaultUnlock()` opens it and waits; confirming or cancelling settles
 * every waiting call. Before the vault exists there is nothing to unlock, so it
 * opens the vault window to create one instead of asking for a password that
 * cannot be right.
 */
export function VaultUnlockDialog() {
  const { t } = useAppTranslation();
  const state = useVaultUnlockState();
  const [initialized, setInitialized] = useState(true);

  useEffect(() => {
    if (!state.open) return;
    let alive = true;
    void vaultStatus()
      .then((status) => {
        if (alive) setInitialized(status.initialized);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [state.open]);

  const setUp = () => {
    state.cancel();
    void openVaultWindow();
  };

  return (
    <Dialog open={state.open} onOpenChange={(next) => !next && state.cancel()}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{t(initialized ? "vault.unlock.title" : "vault.setup.title")}</DialogTitle>
          <DialogDescription>
            {t(initialized ? "vault.unlock.description" : "vault.setup.description")}
          </DialogDescription>
        </DialogHeader>
        {initialized ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void state.submit();
            }}
            className="space-y-4"
          >
            <div className="space-y-2">
              <Label htmlFor="vault-global-unlock">{t("vault.unlock.password")}</Label>
              <Input
                id="vault-global-unlock"
                autoFocus
                type="password"
                autoComplete="current-password"
                value={state.password}
                onChange={(event) => state.setPassword(event.target.value)}
                aria-invalid={state.error ? true : undefined}
              />
              {state.error && (
                <p className="text-destructive text-sm">{t(vaultErrorKeyFromCode(state.error))}</p>
              )}
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={state.cancel}>
                {t("vault.unlock.cancel")}
              </Button>
              <Button type="submit" disabled={state.submitting || !state.password}>
                {t("vault.unlock.submit")}
              </Button>
            </DialogFooter>
          </form>
        ) : (
          <DialogFooter>
            <Button type="button" variant="outline" onClick={state.cancel}>
              {t("vault.unlock.cancel")}
            </Button>
            <Button type="button" onClick={setUp}>
              {t("vault.setup.submit")}
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
