import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  isVaultError,
  vaultList,
  vaultLock,
  vaultRemove,
  vaultReveal,
  vaultSet,
  vaultStatus,
  vaultTouch,
} from "@/commands";
import type { VaultEntryView, VaultSetInput, VaultStatus } from "@/commands";

export type VaultController = {
  status: VaultStatus | null;
  entries: VaultEntryView[];
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  lock: (forget?: boolean) => Promise<void>;
  reveal: (id: string, password: string) => Promise<string>;
  setEntry: (input: VaultSetInput, password?: string | null) => Promise<void>;
  removeEntry: (id: string, password?: string | null) => Promise<void>;
  touch: () => void;
};

function describe(error: unknown): string {
  if (isVaultError(error)) return error.code;
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "message" in error)
    return String(error.message);
  return String(error);
}

export function useVault(): VaultController {
  const [status, setStatus] = useState<VaultStatus | null>(null);
  const [entries, setEntries] = useState<VaultEntryView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const lastTouch = useRef(0);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const nextStatus = await vaultStatus();
      setStatus(nextStatus);
      if (!nextStatus.unlocked) {
        setEntries([]);
      } else {
        setEntries(await vaultList());
      }
      setError(null);
    } catch (failure) {
      setError(describe(failure));
      setEntries([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    let alive = true;
    const subscriptions = Promise.all([
      listen<{ reason?: string }>("vault:locked", () => {
        if (!alive) return;
        setEntries([]);
        setStatus((current) =>
          current ? { ...current, unlocked: false, idleDeadline: null } : current
        );
        void refresh();
      }),
      listen("vault:changed", () => {
        if (alive) void refresh();
      }),
    ]);
    return () => {
      alive = false;
      subscriptions.then((unlisteners) => unlisteners.forEach((unlisten) => unlisten()));
    };
  }, [refresh]);

  const lock = useCallback(async (forget = false) => {
    const next = await vaultLock(forget);
    setStatus(next);
    setEntries([]);
    setError(null);
  }, []);

  const reveal = useCallback(
    async (id: string, password: string) => (await vaultReveal(id, password)).value,
    []
  );

  const setEntry = useCallback(
    async (input: VaultSetInput, password?: string | null) => {
      await vaultSet(input, password);
      await refresh();
    },
    [refresh]
  );

  const removeEntry = useCallback(
    async (id: string, password?: string | null) => {
      await vaultRemove(id, password);
      await refresh();
    },
    [refresh]
  );

  const touch = useCallback(() => {
    const now = Date.now();
    if (document.visibilityState !== "visible" || now - lastTouch.current < 60_000) return;
    lastTouch.current = now;
    void vaultTouch().catch(() => undefined);
  }, []);

  useEffect(() => {
    const onActivity = () => touch();
    window.addEventListener("pointerdown", onActivity);
    window.addEventListener("keydown", onActivity);
    return () => {
      window.removeEventListener("pointerdown", onActivity);
      window.removeEventListener("keydown", onActivity);
    };
  }, [touch]);

  return { status, entries, loading, error, refresh, lock, reveal, setEntry, removeEntry, touch };
}
