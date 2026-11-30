import { useCallback, useState } from "react";
import {
  vaultList,
  vaultLock,
  vaultRemove,
  vaultReveal,
  vaultSet,
  vaultStatus,
  vaultTouch,
} from "@/commands";
import type { VaultEntryView, VaultSetInput, VaultStatus } from "@/commands";

/**
 * What the vault page drives. F1 owns the real implementation from W1; A0
 * freezes the shape so the page and the module lanes can be written against it.
 */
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

function describe(failure: unknown): string {
  if (typeof failure === "object" && failure !== null) {
    const message = (failure as { message?: unknown }).message;
    if (typeof message === "string") return message;
  }
  return failure instanceof Error ? failure.message : String(failure);
}

/**
 * The vault page's state. This A0 body keeps the frozen controller usable for
 * the page shell; F1 replaces it with the lock/unlock, reveal window and
 * event-driven refresh.
 */
export function useVault(): VaultController {
  const [status, setStatus] = useState<VaultStatus | null>(null);
  const [entries, setEntries] = useState<VaultEntryView[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const nextStatus = await vaultStatus();
      const nextEntries = nextStatus.unlocked ? await vaultList() : [];
      setStatus(nextStatus);
      setEntries(nextEntries);
      setError(null);
    } catch (failure) {
      setError(describe(failure));
    } finally {
      setLoading(false);
    }
  }, []);

  const lock = useCallback(async (forget = false) => {
    try {
      const nextStatus = await vaultLock(forget);
      setStatus(nextStatus);
      setEntries([]);
      setError(null);
    } catch (failure) {
      setError(describe(failure));
    }
  }, []);

  const reveal = useCallback(async (id: string, password: string) => {
    const revealed = await vaultReveal(id, password);
    return revealed.value;
  }, []);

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
    void vaultTouch().catch(() => undefined);
  }, []);

  return { status, entries, loading, error, refresh, lock, reveal, setEntry, removeEntry, touch };
}
