import { useState } from "react";
import { Loader2 } from "lucide-react";
import { useAppTranslation } from "@/hooks/use-app-translation";
import type { VaultMigrationReport, VaultMigrationStatus } from "@/commands";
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

/** The minimum the vault accepts; the backend rejects anything shorter too. */
const MIN_PASSWORD_LENGTH = 12;

type VaultMigrationDialogProps = {
  scan: VaultMigrationStatus;
  report: VaultMigrationReport | null;
  running: boolean;
  /** An i18n key for the failure, or null. */
  error: string | null;
  onSubmit: (password: string, remember: boolean) => Promise<void>;
  /** Dismisses a finished migration; a failed one only offers a retry. */
  onClose: () => void;
};

/**
 * The forced first-run migration.
 *
 * It cannot be dismissed: plaintext credentials must move into the vault before
 * the modules are used, so the only ways out are finishing or quitting the app.
 * A failed run keeps the dialog and its password, and nothing has been deleted,
 * so the same button tries again.
 */
export function VaultMigrationDialog({
  scan,
  report,
  running,
  error,
  onSubmit,
  onClose,
}: VaultMigrationDialogProps) {
  const { t } = useAppTranslation();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [remember, setRemember] = useState(true);

  const creating = !scan.initialized;
  const tooShort = creating && password.length > 0 && password.length < MIN_PASSWORD_LENGTH;
  const mismatch = creating && confirm.length > 0 && confirm !== password;
  const ready =
    password.length > 0 &&
    (!creating || (password.length >= MIN_PASSWORD_LENGTH && confirm === password));
  const failed =
    Boolean(report?.modules.some((module) => module.errors.length > 0)) || Boolean(error);

  const submit = () => void onSubmit(password, remember);

  return (
    <Dialog open onOpenChange={() => undefined}>
      <DialogContent showCloseButton={false} className="flex max-h-[85vh] flex-col overflow-y-auto">
        <DialogHeader className="shrink-0">
          <DialogTitle>{t("vault.migration.title")}</DialogTitle>
          <DialogDescription>{t("vault.migration.description")}</DialogDescription>
        </DialogHeader>

        {report ? (
          <>
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
              {failed ? (
                <ErrorNote alert={!running}>{t("vault.migration.failed")}</ErrorNote>
              ) : (
                <p className="text-sm font-medium">{t("vault.migration.done")}</p>
              )}
              {error && failed && (
                <ErrorNote alert={!running} className="text-xs">
                  {t(error)}
                </ErrorNote>
              )}
              <div className="divide-border divide-y">
                {report.modules.map((module) => (
                  <div key={module.module} className="space-y-1 py-2 first:pt-0 last:pb-0">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <p className="text-sm font-medium">{t(`vault.module.${module.module}`)}</p>
                      <p className="text-muted-foreground text-xs tabular-nums">
                        {t("vault.migration.moduleCounts", {
                          found: module.found,
                          migrated: module.migrated,
                          skipped: module.skipped,
                        })}
                      </p>
                    </div>
                    {module.errors.map((message) => (
                      <ErrorNote key={message} className="text-xs">
                        {message}
                      </ErrorNote>
                    ))}
                  </div>
                ))}
              </div>
            </div>
            <DialogFooter className="shrink-0">
              {failed ? (
                <Button type="button" disabled={running} onClick={submit}>
                  {running && (
                    <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden />
                  )}
                  {running ? t("vault.migration.running") : t("vault.migration.retry")}
                </Button>
              ) : (
                <Button type="button" onClick={onClose}>
                  {t("vault.migration.close")}
                </Button>
              )}
            </DialogFooter>
          </>
        ) : (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
            className="flex min-h-0 flex-1 flex-col gap-4"
          >
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto pr-1">
              <p className="text-sm">
                {t("vault.migration.found", {
                  count: scan.modules.reduce((sum: number, item) => sum + item.count, 0),
                })}
              </p>
              <div className="space-y-2">
                <Label htmlFor="vault-migration-password">
                  {t(creating ? "vault.setup.password" : "vault.locked.password")}
                </Label>
                <Input
                  id="vault-migration-password"
                  autoFocus
                  type="password"
                  autoComplete={creating ? "new-password" : "current-password"}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  aria-invalid={tooShort || undefined}
                  aria-describedby={tooShort ? "vault-migration-password-error" : undefined}
                />
                {tooShort && (
                  <ErrorNote id="vault-migration-password-error">
                    {t("vault.error.invalidPassword")}
                  </ErrorNote>
                )}
              </div>
              {creating && (
                <>
                  <div className="space-y-2">
                    <Label htmlFor="vault-migration-confirm">{t("vault.setup.confirm")}</Label>
                    <Input
                      id="vault-migration-confirm"
                      type="password"
                      autoComplete="new-password"
                      value={confirm}
                      onChange={(event) => setConfirm(event.target.value)}
                      aria-invalid={mismatch || undefined}
                      aria-describedby={mismatch ? "vault-migration-confirm-error" : undefined}
                    />
                    {mismatch && (
                      <ErrorNote id="vault-migration-confirm-error">
                        {t("vault.error.mismatch")}
                      </ErrorNote>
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
                      <span>{t("vault.setup.remember")}</span>
                    </label>
                    <p className="text-muted-foreground pl-6 text-xs">
                      {t("vault.setup.rememberHint")}
                    </p>
                  </div>
                </>
              )}
              {error && <ErrorNote alert>{t(error)}</ErrorNote>}
            </div>
            <DialogFooter className="shrink-0">
              <Button type="submit" disabled={running || !ready}>
                {running && (
                  <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden />
                )}
                {running ? t("vault.migration.running") : t("vault.migration.start")}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
