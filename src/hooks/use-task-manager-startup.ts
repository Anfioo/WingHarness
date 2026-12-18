import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  argusErrorKey,
  argusStartupList,
  argusStartupSetEnabled,
  isArgusError,
  type StartupItem,
} from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";

export function useTaskManagerStartup() {
  const { t } = useAppTranslation();
  const [items, setItems] = useState<StartupItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());
  const [unconfirmed, setUnconfirmed] = useState<ReadonlySet<string>>(() => new Set());
  const mounted = useRef(true);

  /** Returns false when the read-back failed, so callers can mark items stale. */
  const load = useCallback(async (): Promise<boolean> => {
    setLoading(true);
    try {
      const next = await argusStartupList();
      if (!mounted.current) return true;
      setItems(next);
      setError(null);
      setUnconfirmed(new Set());
      return true;
    } catch (cause) {
      if (!mounted.current) return false;
      setError(cause);
      return false;
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void load();
    const refresh = () => {
      if (document.visibilityState === "visible") void load();
    };
    const timer = window.setInterval(refresh, 10_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      mounted.current = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [load]);

  const setEnabled = useCallback(
    async (item: StartupItem, enabled: boolean) => {
      if (item.blocked || pending.has(item.id)) return;
      const previous = item.enabled;
      setPending((current) => new Set(current).add(item.id));
      setItems((current) =>
        current.map((entry) => (entry.id === item.id ? { ...entry, enabled } : entry))
      );
      let changed = false;
      try {
        await argusStartupSetEnabled(item.id, enabled);
        changed = true;
        toast.success(
          t(enabled ? "taskManager.startup.toast.enabled" : "taskManager.startup.toast.disabled", {
            name: item.name,
          })
        );
      } catch (cause) {
        const reason = isArgusError(cause)
          ? t(argusErrorKey(cause.code))
          : t("taskManager.error.internal");
        toast.error(t("taskManager.startup.toast.failed", { name: item.name }), {
          description: reason,
        });
        if (mounted.current) {
          // Roll the optimistic switch back to the last confirmed state.
          setItems((current) =>
            current.map((entry) => (entry.id === item.id ? { ...entry, enabled: previous } : entry))
          );
        }
      }

      const reloaded = await load();
      if (mounted.current) {
        if (!reloaded) {
          // Either the action or the read-back failed; keep the row flagged until
          // a fresh list confirms the real state.
          setUnconfirmed((current) => new Set(current).add(item.id));
          if (!changed) {
            setItems((current) =>
              current.map((entry) =>
                entry.id === item.id ? { ...entry, enabled: previous } : entry
              )
            );
          }
        }
        setPending((current) => {
          const next = new Set(current);
          next.delete(item.id);
          return next;
        });
      }
    },
    [load, pending, t]
  );

  return { items, loading, error, pending, unconfirmed, load, setEnabled };
}
