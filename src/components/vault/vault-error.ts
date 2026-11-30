import type { VaultErrorCode } from "@/commands";

/**
 * The i18n key for a rejected vault command.
 *
 * The command rejects with a `{ code, message, detail }` object, and the
 * message is meant for logs: the page shows the translated line for the code
 * and nothing else. A rejection that is not a vault error is reported as an
 * internal failure rather than with its raw message.
 */
const ERROR_KEYS: Record<VaultErrorCode, string> = {
  "not-initialized": "vault.error.notInitialized",
  "already-initialized": "vault.error.alreadyInitialized",
  locked: "vault.error.locked",
  "wrong-password": "vault.error.wrongPassword",
  corrupt: "vault.error.corrupt",
  "invalid-password": "vault.error.invalidPassword",
  "not-found": "vault.error.notFound",
  "unsupported-version": "vault.error.unsupportedVersion",
  "keychain-unavailable": "vault.error.keychainUnavailable",
  io: "vault.error.io",
  "not-implemented": "vault.error.internal",
  internal: "vault.error.internal",
};

/** The error code carried by a rejection, or null. */
export function vaultErrorCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("code" in error)) return null;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : null;
}

/** The i18n key describing a rejected vault command. */
export function vaultErrorKey(error: unknown): string {
  return vaultErrorKeyFromCode(vaultErrorCode(error));
}

/** The i18n key for a stored error code, e.g. the one kept by `useVault`. */
export function vaultErrorKeyFromCode(code: string | null): string {
  return (code && ERROR_KEYS[code as VaultErrorCode]) || "vault.error.internal";
}
