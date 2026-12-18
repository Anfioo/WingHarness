import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { vaultStatus } from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useVaultUnlockState } from "@/hooks/use-vault-unlock";
import { openVaultWindow } from "@/lib/vault-window";
import { focusActiveHeading, useDialogReturnFocus } from "@/lib/dialog-return-focus";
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
import { ErrorNote } from "@/components/vault/error-note";
import { vaultErrorKeyFromCode } from "@/components/vault/vault-error";

type CheckState =
  { phase: "checking" } | { phase: "failed" } | { phase: "ready"; initialized: boolean };

/**
 * The unlock prompt a module page raises when a command needs the vault.
 *
 * `requestVaultUnlock()` opens it and waits; confirming or cancelling settles
 * every waiting call. Before the vault exists there is nothing to unlock, so it
 * offers the vault window to create one instead of asking for a password that
 * cannot be right. The dialog first confirms which branch applies so the
 * password form never flashes before an uninitialized vault is known.
 */
export function VaultUnlockDialog() {
  const { t } = useAppTranslation();
  const state = useVaultUnlockState();
  const [check, setCheck] = useState<CheckState>({ phase: "checking" });
  const requestId = useRef(0);
  const dialogFocus = useDialogReturnFocus();
  const wasOpen = useRef(false);
  const skipReturnFocus = useRef(false);

  const query = useCallback(() => {
    const id = ++requestId.current;
    setCheck({ phase: "checking" });
    void vaultStatus()
      .then((status) => {
        if (requestId.current === id) {
          setCheck({ phase: "ready", initialized: status.initialized });
        }
      })
      .catch(() => {
        if (requestId.current === id) setCheck({ phase: "failed" });
      });
  }, []);

  useEffect(() => {
    if (!state.open) {
      requestId.current += 1;
      return;
    }
    skipReturnFocus.current = false;
    query();
  }, [state.open, query]);

  useLayoutEffect(() => {
    if (state.open && !wasOpen.current) dialogFocus.remember();
    wasOpen.current = state.open;
  }, [state.open, dialogFocus]);

  const setUp = () => {
    skipReturnFocus.current = true;
    state.cancel();
    void openVaultWindow();
  };

  const checking = check.phase === "checking";
  const failed = check.phase === "failed";
  const setup = check.phase === "ready" && !check.initialized;
  const unlock = check.phase === "ready" && check.initialized;

  const title = checking
    ? t("vault.unlock.checkingTitle")
    : failed
      ? t("vault.unlock.checkingTitle")
      : setup
        ? t("vault.unlock.setupTitle")
        : t("vault.unlock.title");
  const description = checking
    ? t("vault.unlock.checkingDescription")
    : failed
      ? t("vault.unlock.checkFailedHint")
      : setup
        ? t("vault.unlock.setupDescription")
        : t("vault.unlock.description");

  return (
    <Dialog
      open={state.open}
      onOpenChange={(next) => {
        if (!next && state.submitting) return;
        if (!next) state.cancel();
      }}
    >
      <DialogContent
        showCloseButton={false}
        className="flex max-h-[85vh] flex-col overflow-y-auto"
        onCloseAutoFocus={(event) => {
          if (skipReturnFocus.current) {
            skipReturnFocus.current = false;
            event.preventDefault();
            return;
          }
          dialogFocus.restore(() => focusActiveHeading())(event);
        }}
      >
        <DialogHeader className="shrink-0">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>

        {unlock ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void state.submit();
            }}
            className="flex min-h-0 flex-1 flex-col gap-4"
            aria-busy={state.submitting || undefined}
          >
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto pr-1">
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
                  aria-describedby={state.error ? "vault-global-unlock-error" : undefined}
                />
                {state.error && (
                  <ErrorNote id="vault-global-unlock-error" alert>
                    {t(vaultErrorKeyFromCode(state.error))}
                  </ErrorNote>
                )}
              </div>
            </div>
            <DialogFooter className="shrink-0">
              <Button
                type="button"
                variant="outline"
                disabled={state.submitting}
                onClick={state.cancel}
              >
                {t("vault.unlock.cancel")}
              </Button>
              <Button type="submit" disabled={state.submitting || !state.password}>
                {state.submitting && (
                  <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden />
                )}
                {state.submitting ? t("vault.unlock.submitting") : t("vault.unlock.submit")}
              </Button>
            </DialogFooter>
          </form>
        ) : (
          <>
            <div className="min-h-0 flex-1 overflow-y-auto pr-1">
              {checking ? (
                <div role="status" className="flex items-center gap-2 text-sm">
                  <Loader2
                    className="size-4 shrink-0 animate-spin motion-reduce:animate-none"
                    aria-hidden
                  />
                  <span>{t("vault.unlock.checking")}</span>
                </div>
              ) : failed ? (
                <ErrorNote alert>{t("vault.unlock.checkFailed")}</ErrorNote>
              ) : (
                <p className="text-sm">{t("vault.unlock.setupDescription")}</p>
              )}
            </div>
            <DialogFooter className="shrink-0">
              <Button type="button" variant="outline" onClick={state.cancel}>
                {t("vault.unlock.cancel")}
              </Button>
              {failed ? (
                <Button type="button" onClick={query}>
                  {t("vault.unlock.retry")}
                </Button>
              ) : setup ? (
                <Button type="button" onClick={setUp}>
                  {t("vault.unlock.goToSetup")}
                </Button>
              ) : null}
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
