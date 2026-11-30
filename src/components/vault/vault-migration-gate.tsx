import { useCallback, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  vaultInit,
  vaultMigrate,
  vaultMigrationStatus,
  vaultStatus,
  vaultUnlock,
} from "@/commands";
import type { VaultMigrationReport, VaultMigrationStatus } from "@/commands";
import { vaultErrorKey } from "@/components/vault/vault-error";
import { VaultMigrationDialog } from "./vault-migration-dialog";

/**
 * The mount point that forces the first migration.
 *
 * Plaintext credentials in the four modules are moved into the vault before the
 * page behind this gate is used: there is no "later". The gate is inert once
 * the vault reports no plaintext left, and it never blocks the app from
 * starting — quitting the window is always possible.
 */
export function VaultMigrationGate() {
  const [scan, setScan] = useState<VaultMigrationStatus | null>(null);
  const [report, setReport] = useState<VaultMigrationReport | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(false);

  const check = useCallback(async () => {
    const next = await vaultMigrationStatus().catch(() => null);
    setScan(next);
  }, []);

  useEffect(() => {
    void check();
    let alive = true;
    const subscription = listen("vault:changed", () => {
      if (alive) void check();
    });
    return () => {
      alive = false;
      subscription.then((unlisten) => unlisten());
    };
  }, [check]);

  const run = async (password: string, remember: boolean) => {
    setRunning(true);
    setError(null);
    try {
      const status = await vaultStatus();
      if (!status.initialized) await vaultInit(password, remember);
      else await vaultUnlock(password, false);
      setReport(await vaultMigrate());
    } catch (failure) {
      setError(vaultErrorKey(failure));
    } finally {
      setRunning(false);
    }
  };

  // A finished run keeps its report on screen until it is dismissed; otherwise
  // the gate is only there while plaintext is still waiting to move.
  if (!scan || dismissed || (!scan.needed && !report)) return null;

  return (
    <VaultMigrationDialog
      scan={scan}
      report={report}
      running={running}
      error={error}
      onSubmit={run}
      onClose={() => setDismissed(true)}
    />
  );
}
