import { useCallback, useEffect, useState } from "react";
import { vaultUnlock } from "@/commands";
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

type Pending = { resolve: (value: boolean) => void };
const pending: Pending[] = [];
let openRequest: (() => void) | null = null;

export function requestVaultUnlock(): Promise<boolean> {
  return new Promise((resolve) => {
    pending.push({ resolve });
    openRequest?.();
  });
}

export function useVaultUnlockState(): VaultUnlockState {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    openRequest = () => {
      setOpen(true);
      setPassword("");
      setError(null);
    };
    if (pending.length > 0) openRequest();
    return () => {
      if (openRequest) openRequest = null;
      setPassword("");
    };
  }, []);

  const cancel = useCallback(() => {
    const waiting = pending.splice(0);
    waiting.forEach(({ resolve }) => resolve(false));
    setPassword("");
    setError(null);
    setOpen(false);
  }, []);

  const submit = useCallback(async () => {
    setSubmitting(true);
    setError(null);
    try {
      await vaultUnlock(password, false);
      const waiting = pending.splice(0);
      waiting.forEach(({ resolve }) => resolve(true));
      setPassword("");
      setOpen(false);
    } catch (failure) {
      const code =
        typeof failure === "object" && failure !== null && "code" in failure
          ? String(failure.code)
          : "internal";
      setError(code);
    } finally {
      setSubmitting(false);
    }
  }, [password]);

  return { open, password, setPassword, submitting, error, submit, cancel };
}

export async function withVaultUnlock<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!isVaultLocked(error) || !(await requestVaultUnlock())) throw error;
    return run();
  }
}
