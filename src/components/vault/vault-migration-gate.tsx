import { useCallback, useEffect, useState } from "react";
import { vaultInit, vaultMigrate, vaultMigrationStatus, vaultUnlock } from "@/commands";
import type { VaultMigrationReport, VaultMigrationStatus } from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useVaultUnlockState } from "@/hooks/use-vault-unlock";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export function VaultMigrationGate() {
  const { t } = useAppTranslation();
  const [scan, setScan] = useState<VaultMigrationStatus | null>(null);
  const [report, setReport] = useState<VaultMigrationReport | null>(null);
  const [open, setOpen] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const unlock = useVaultUnlockState();

  const check = useCallback(async () => {
    const next = await vaultMigrationStatus().catch(() => null);
    setScan(next);
    setOpen(Boolean(next?.needed));
  }, []);
  useEffect(() => {
    void check();
  }, [check]);

  const migrate = async () => {
    setRunning(true);
    setError(null);
    try {
      if (!scan?.initialized) await vaultInit(unlock.password, false);
      else await vaultUnlock(unlock.password, false);
      setReport(await vaultMigrate());
      setOpen(false);
    } catch (failure) {
      setError(String(failure));
    } finally {
      setRunning(false);
      unlock.setPassword("");
    }
  };

  if (!scan?.needed) return null;
  return (
    <Dialog open={open} onOpenChange={() => undefined}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{t("vault.migration.title")}</DialogTitle>
          <DialogDescription>{t("vault.migration.description")}</DialogDescription>
        </DialogHeader>
        {report ? (
          <div className="space-y-2 text-sm">
            {report.modules.map((module) => (
              <p key={module.module}>
                {t("vault.migration.module", {
                  module: t(`vault.module.${module.module}`),
                  found: module.found,
                  migrated: module.migrated,
                  skipped: module.skipped,
                })}
              </p>
            ))}
          </div>
        ) : (
          <>
            <p className="text-sm">
              {t("vault.migration.found", {
                count: scan.modules.reduce((sum: number, item) => sum + item.count, 0),
              })}
            </p>
            <input
              className="h-9 w-full rounded-md border bg-transparent px-3"
              type="password"
              value={unlock.password}
              onChange={(event) => unlock.setPassword(event.target.value)}
              placeholder={t("vault.locked.password")}
            />
            {error && <p className="text-destructive text-sm">{error}</p>}
          </>
        )}
        <DialogFooter>
          <Button onClick={() => void migrate()} disabled={running || !unlock.password}>
            {running ? t("vault.migration.running") : t("vault.migration.start")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
