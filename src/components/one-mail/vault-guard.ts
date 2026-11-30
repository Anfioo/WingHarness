// Part of the one-mail module, adapted from OneMail
// (https://github.com/zhihui-hu/one-mail), AGPL-3.0-only.
// See `src-tauri/one-mail-core/UPSTREAM.md` for the porting record.

import { vaultStatus } from "@/commands";
import { requestVaultUnlock } from "@/hooks/use-vault-unlock";

/**
 * Opens the global unlock prompt when the vault is locked.
 *
 * `syncNow` and `retryOutbox` settle their own failures, so a caller cannot
 * react to a `vault-locked` rejection from them. Asking before the call is what
 * lets a user-initiated sync or resend unlock the vault and run.
 */
export async function ensureVaultUnlocked(): Promise<boolean> {
  try {
    const status = await vaultStatus();
    return status.unlocked || (await requestVaultUnlock());
  } catch {
    // Without a status the action reports its own failure.
    return true;
  }
}
