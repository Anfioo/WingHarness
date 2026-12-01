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

  const submit = () => void onSubmit(password, remember);

  return (
    <Dialog open onOpenChange={() => undefined}>
      <DialogContent showCloseButton={false} className="max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("vault.migration.title")}</DialogTitle>
          <DialogDescription>{t("vault.migration.description")}</DialogDescription>
        </DialogHeader>

        {report ? (
          <div className="space-y-3">
            <p className="text-sm">{t("vault.migration.done")}</p>
            <div className="space-y-2 text-sm">
              {report.modules.map((module) => (
                <div key={module.module} className="space-y-1">
                  <p>
                    {t("vault.migration.module", {
                      module: t(`vault.module.${module.module}`),
                      found: module.found,
                      migrated: module.migrated,
                      skipped: module.skipped,
                    })}
                  </p>
                  {module.errors.map((message) => (
                    <p key={message} className="text-destructive text-xs break-all">
                      {message}
                    </p>
                  ))}
                </div>
              ))}
            </div>
            {report.modules.some((module) => module.errors.length > 0) && (
              <p className="text-destructive text-sm">{t("vault.migration.failed")}</p>
            )}
            {error && <p className="text-destructive text-sm">{t(error)}</p>}
          </div>
        ) : (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
            className="space-y-4"
          >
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
                aria-invalid={tooShort || error ? true : undefined}
              />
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
              </>
            )}
            {tooShort && (
              <p className="text-destructive text-sm">{t("vault.error.invalidPassword")}</p>
            )}
            {mismatch && <p className="text-destructive text-sm">{t("vault.error.mismatch")}</p>}
            {error && <p className="text-destructive text-sm">{t(error)}</p>}
            <DialogFooter>
              <Button type="submit" disabled={running || !ready}>
                {running && <Loader2 className="animate-spin" />}
                {running ? t("vault.migration.running") : t("vault.migration.start")}
              </Button>
            </DialogFooter>
          </form>
        )}

        {report && (
          <DialogFooter>
            {report.modules.some((module) => module.errors.length > 0) ? (
              <Button type="button" disabled={running} onClick={submit}>
                {running && <Loader2 className="animate-spin" />}
                {running ? t("vault.migration.running") : t("vault.migration.retry")}
              </Button>
            ) : (
              <Button type="button" onClick={onClose}>
                {t("vault.migration.close")}
              </Button>
            )}
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
