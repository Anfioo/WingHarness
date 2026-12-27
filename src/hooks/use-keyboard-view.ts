import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import i18n from "@/i18n";
import {
  keyboardViewClearAll,
  keyboardViewClearToday,
  keyboardViewSettingsUpdate,
  keyboardViewSnapshot,
  type StatsRange,
  type StatsSettings,
  type StatsSnapshot,
} from "@/commands";
import { keyboardViewErrorKey } from "@/lib/keyboard-view/error-key";

export type KeyboardViewPage = {
  snapshot: StatsSnapshot | null;
  range: StatsRange;
  setRange: (range: StatsRange) => void;
  selectedVk: number | null;
  setSelectedVk: (vk: number | null) => void;
  loading: boolean;
  refreshing: boolean;
  busy: boolean;
  errorKey: string | null;
  refresh: () => Promise<void>;
  updateSettings: (patch: Partial<StatsSettings>) => Promise<void>;
  clearToday: () => Promise<void>;
  clearAll: () => Promise<void>;
};

const POLL_INTERVAL_MS = 3000;

/** State orchestration for the keyboard statistics page; no events are listened to. */
export function useKeyboardView(): KeyboardViewPage {
  const [snapshot, setSnapshot] = useState<StatsSnapshot | null>(null);
  const [range, setRangeState] = useState<StatsRange>("today");
  const [selectedVk, setSelectedVk] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const rangeRef = useRef(range);
  const snapshotRef = useRef(snapshot);
  rangeRef.current = range;
  snapshotRef.current = snapshot;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadSnapshot = useCallback(async (targetRange: StatsRange, silent: boolean) => {
    try {
      const next = await keyboardViewSnapshot(targetRange);
      if (!mountedRef.current) return;
      setSnapshot(next);
      setErrorKey(null);
    } catch (error) {
      if (!mountedRef.current) return;
      // A silent poll failure must never discard the last successful snapshot.
      if (!silent) setErrorKey(keyboardViewErrorKey(error));
    }
  }, []);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await loadSnapshot(rangeRef.current, false);
    } finally {
      if (mountedRef.current) setRefreshing(false);
      if (mountedRef.current) setLoading(false);
    }
  }, [loadSnapshot]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const setRange = useCallback(
    (next: StatsRange) => {
      setRangeState(next);
      rangeRef.current = next;
      setSelectedVk(null);
      setRefreshing(true);
      void loadSnapshot(next, false).finally(() => {
        if (mountedRef.current) setRefreshing(false);
      });
    },
    [loadSnapshot]
  );

  const updateSettings = useCallback(
    async (patch: Partial<StatsSettings>) => {
      const current = snapshotRef.current?.settings;
      if (!current) return;
      // Layout and palette switches show their own visual feedback; only the
      // collection policy switches need a confirmation toast.
      const policyChanged = patch.enabled !== undefined || patch.countKeyRepeat !== undefined;
      setBusy(true);
      try {
        await keyboardViewSettingsUpdate({ ...current, ...patch });
        await loadSnapshot(rangeRef.current, false);
        if (mountedRef.current && policyChanged) {
          toast.success(i18n.t("keyboardView.policy.saveSuccess"));
        }
      } catch (error) {
        if (mountedRef.current) {
          const key = keyboardViewErrorKey(error);
          setErrorKey(key);
          toast.error(i18n.t("keyboardView.errors.saveFailed"), {
            description: i18n.t(key),
          });
        }
      } finally {
        if (mountedRef.current) setBusy(false);
      }
    },
    [loadSnapshot]
  );

  const clearToday = useCallback(async () => {
    setBusy(true);
    try {
      await keyboardViewClearToday();
      setSelectedVk(null);
      await loadSnapshot(rangeRef.current, false);
      if (mountedRef.current) toast.success(i18n.t("keyboardView.clear.toastToday"));
    } catch (error) {
      if (mountedRef.current) {
        const key = keyboardViewErrorKey(error);
        setErrorKey(key);
        toast.error(i18n.t("keyboardView.errors.clearFailed"), {
          description: i18n.t(key),
        });
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }, [loadSnapshot]);

  const clearAll = useCallback(async () => {
    setBusy(true);
    try {
      await keyboardViewClearAll();
      setSelectedVk(null);
      await loadSnapshot(rangeRef.current, false);
      if (mountedRef.current) toast.success(i18n.t("keyboardView.clear.toastAll"));
    } catch (error) {
      if (mountedRef.current) {
        const key = keyboardViewErrorKey(error);
        setErrorKey(key);
        toast.error(i18n.t("keyboardView.errors.clearFailed"), {
          description: i18n.t(key),
        });
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }, [loadSnapshot]);

  useEffect(() => {
    if (!snapshot?.settings.enabled) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      void loadSnapshot(rangeRef.current, true);
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [snapshot?.settings.enabled, loadSnapshot]);

  return {
    snapshot,
    range,
    setRange,
    selectedVk,
    setSelectedVk,
    loading,
    refreshing,
    busy,
    errorKey,
    refresh,
    updateSettings,
    clearToday,
    clearAll,
  };
}
