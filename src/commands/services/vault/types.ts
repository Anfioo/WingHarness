// DTOs and error discrimination for the credential vault.
//
// Mirrors `vault-core/src/models.rs` and `vault-core/src/error.rs`. Every field
// is camelCase on the wire. The vault's own errors use `VaultErrorCode`; the
// module commands return the separate `vault-locked` code when a secret cannot
// be read, which `isVaultLocked` recognizes.

/** The five modules whose credentials live in the vault. */
export type VaultModule = "servers" | "mail" | "database" | "frp" | "browser";

/** What kind of secret an entry holds. */
export type VaultKind = "password" | "privateKey" | "passphrase" | "token" | "secretKey";

export interface VaultStatus {
  initialized: boolean;
  unlocked: boolean;
  /**
   * The vault window that unlocked the vault for viewing still has its session.
   * Revealing and editing entries requires it; closing that window ends it
   * without locking the vault for the modules.
   */
  session: boolean;
  /** A derived key is stored in the OS keychain for this device. */
  remembered: boolean;
  /** Idle timeout in minutes; 0 means never lock automatically. */
  autoLockMinutes: number;
  /** Unix milliseconds of the idle deadline, or null when locked/never. */
  idleDeadline: number | null;
}

/** An entry without its secret value, as `vault_list` returns it. */
export interface VaultEntryView {
  id: string;
  module: VaultModule;
  ownerId: string;
  field: string;
  kind: VaultKind;
  label: string;
  username: string | null;
  maskedValue: string;
  /** Unix milliseconds. */
  updatedAt: number;
}

/** The payload of `vault_set`: an upsert keyed by the deterministic id. */
export interface VaultSetInput {
  /** Present when editing an existing entry; absent for an upsert. */
  id?: string;
  module: VaultModule;
  ownerId: string;
  field: string;
  kind: VaultKind;
  label: string;
  username?: string | null;
  value: string;
}

/** What `vault_reveal` returns. */
export interface VaultReveal {
  value: string;
}

/** One module's plaintext count in a migration scan. */
export interface ModuleScan {
  module: VaultModule;
  count: number;
}

export interface VaultMigrationStatus {
  initialized: boolean;
  /** Plaintext credentials were found and a migration run is needed. */
  needed: boolean;
  modules: ModuleScan[];
}

/** One module's migration result. */
export interface ModuleMigration {
  module: VaultModule;
  found: number;
  migrated: number;
  skipped: number;
  errors: string[];
}

export interface VaultMigrationReport {
  modules: ModuleMigration[];
}

/** Stable error codes returned by the `vault_*` commands. */
export type VaultErrorCode =
  | "not-initialized"
  | "already-initialized"
  | "locked"
  | "wrong-password"
  | "corrupt"
  | "invalid-password"
  | "not-found"
  | "unsupported-version"
  | "keychain-unavailable"
  | "io"
  | "not-implemented"
  | "internal";

const VAULT_ERROR_CODES: VaultErrorCode[] = [
  "not-initialized",
  "already-initialized",
  "locked",
  "wrong-password",
  "corrupt",
  "invalid-password",
  "not-found",
  "unsupported-version",
  "keychain-unavailable",
  "io",
  "not-implemented",
  "internal",
];

/** Shape of a rejected `vault_*` command. */
export interface VaultError {
  code: VaultErrorCode;
  message: string;
  detail?: Record<string, unknown>;
}

/** Narrow a rejected command to the vault engine's error type. */
export function isVaultError(value: unknown): value is VaultError {
  if (typeof value !== "object" || value === null) return false;
  const code = (value as { code?: unknown }).code;
  return typeof code === "string" && (VAULT_ERROR_CODES as string[]).includes(code);
}

/**
 * Whether a module command refused because the vault is locked.
 *
 * The module error enums each carry the shared `vault-locked` wire code, so
 * this checks that code instead of narrowing to the vault's own error type.
 * Module commands answer with a JSON string rather than an object, so a string
 * is parsed first; a plain message does not parse and is not a lock refusal.
 */
export function isVaultLocked(error: unknown): boolean {
  const parsed = typeof error === "string" ? parseJson(error) : error;
  if (typeof parsed !== "object" || parsed === null) return false;
  return (parsed as { code?: unknown }).code === "vault-locked";
}

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}
