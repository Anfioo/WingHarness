import { useCallback, useEffect, useRef, useState } from "react";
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
  const requestId = useRef(0);

  useEffect(() => {
    const open = () => {
      requestId.current += 1;
      setSubmitting(false);
      setOpen(true);
      setPassword("");
      setError(null);
    };
    openRequest = open;
    if (pending.length > 0) open();
    return () => {
      requestId.current += 1;
      if (openRequest === open) openRequest = null;
      setSubmitting(false);
      setPassword("");
    };
  }, []);

  const cancel = useCallback(() => {
    requestId.current += 1;
    const waiting = pending.splice(0);
    waiting.forEach(({ resolve }) => resolve(false));
    setPassword("");
    setError(null);
    setSubmitting(false);
    setOpen(false);
  }, []);

  const submit = useCallback(async () => {
    const id = ++requestId.current;
    setSubmitting(true);
    setError(null);
    try {
      await vaultUnlock(password, false);
      if (requestId.current !== id) return;
      const waiting = pending.splice(0);
      waiting.forEach(({ resolve }) => resolve(true));
      setPassword("");
      setOpen(false);
    } catch (failure) {
      if (requestId.current !== id) return;
      const code =
        typeof failure === "object" && failure !== null && "code" in failure
          ? String(failure.code)
          : "internal";
      setError(code);
    } finally {
      if (requestId.current === id) setSubmitting(false);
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
