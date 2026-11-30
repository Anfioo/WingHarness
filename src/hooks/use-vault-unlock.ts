import { isVaultLocked } from "@/commands/services/vault";

export { isVaultLocked };

export type VaultUnlockState = {
  open: boolean;
  password: string;
  setPassword: (value: string) => void;
  submitting: boolean;
  error: string | null;
  submit: () => Promise<void>;
  cancel: () => void;
};

/**
 * Opens the app-wide unlock dialog and resolves once the user confirms.
 *
 * A0 has no dialog yet, so the stub resolves `false`; F1 implements the real
 * promise and the retry helper below starts forwarding through it.
 */
export function requestVaultUnlock(): Promise<boolean> {
  return Promise.resolve(false);
}

/**
 * The unlock dialog's state. A0 returns an inert state; F1 replaces the body
 * with the shared dialog controller.
 */
export function useVaultUnlockState(): VaultUnlockState {
  return {
    open: false,
    password: "",
    setPassword: () => undefined,
    submitting: false,
    error: null,
    submit: () => Promise.resolve(),
    cancel: () => undefined,
  };
}

/**
 * Runs `run`, offering the unlock dialog when the vault is locked and retrying
 * once after a successful unlock. A0 simply runs the operation.
 */
export async function withVaultUnlock<T>(run: () => Promise<T>): Promise<T> {
  return run();
}
