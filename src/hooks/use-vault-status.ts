import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { vaultStatus, type VaultStatus } from "@/commands";

/**
 * The vault's status for a module form's "in vault" marker.
 *
 * It is deliberately lighter than `useVault`: the modules only need to know
 * whether the vault is unlocked and whether the vault window currently has a
 * viewing session, not the entry list.
 */
export function useVaultStatus(): VaultStatus | null {
  const [status, setStatus] = useState<VaultStatus | null>(null);

  useEffect(() => {
    let alive = true;

    const refresh = () => {
      vaultStatus()
        .then((next) => {
          if (alive) setStatus(next);
        })
        .catch(() => undefined);
    };

    void refresh();
    const subscriptions = Promise.all([
      listen("vault:changed", refresh),
      listen("vault:locked", refresh),
    ]);
    // The session ends when the vault window is destroyed; the event fires in
    // that window's process, so a focus change is the module window's cue to
    // pick up the new state.
    const onFocus = () => refresh();
    window.addEventListener("focus", onFocus);

    return () => {
      alive = false;
      subscriptions.then((unlisten) => unlisten.forEach((stop) => stop()));
      window.removeEventListener("focus", onFocus);
    };
  }, []);

  return status;
}
