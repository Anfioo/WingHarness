import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import i18n from "@/i18n";
import {
  keyboardViewClearAll,
  keyboardViewClearToday,
  keyboardViewPressedKeys,
  keyboardViewSettingsUpdate,
  keyboardViewSnapshot,
  type StatsRange,
  type StatsSettings,
  type StatsSnapshot,
} from "@/commands";
import { keyboardViewErrorKey } from "@/lib/keyboard-view/error-key";
import { usePageActive } from "@/lib/page-active";

export type KeyboardViewPage = {
  snapshot: StatsSnapshot | null;
  range: StatsRange;
  setRange: (range: StatsRange) => void;
  selectedVk: number | null;
  setSelectedVk: (vk: number | null) => void;
  pressedVks: number[];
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
const PRESSED_POLL_INTERVAL_MS = 90;
const RELEASE_REFRESH_THROTTLE_MS = 600;

function documentIsVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState === "visible";
}

/** State orchestration for the keyboard statistics page; no events are listened to. */
export function useKeyboardView(): KeyboardViewPage {
  const [snapshot, setSnapshot] = useState<StatsSnapshot | null>(null);
  const [range, setRangeState] = useState<StatsRange>("today");
  const [selectedVk, setSelectedVk] = useState<number | null>(null);
  const [pressedVks, setPressedVks] = useState<number[]>([]);
  const [documentVisible, setDocumentVisible] = useState(documentIsVisible);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);

  const pageActive = usePageActive();
  const mountedRef = useRef(true);
  const rangeRef = useRef(range);
  const snapshotRef = useRef(snapshot);
  const pressedVksRef = useRef<number[]>([]);
  const hadPressedRef = useRef(false);
  const lastReleaseRefreshAtRef = useRef(0);
  rangeRef.current = range;
  snapshotRef.current = snapshot;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const handleVisibility = () => setDocumentVisible(documentIsVisible());
    document.addEventListener("visibilitychange", handleVisibility);
    return () => document.removeEventListener("visibilitychange", handleVisibility);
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

  const enabled = snapshot?.settings.enabled ?? false;
  const pageVisible = pageActive && documentVisible;

  // Snapshot polling runs only while collection is enabled and the page is both
  // active in the shell and visible; regaining visibility or focus refreshes
  // immediately instead of waiting for the next 3 s tick.
  useEffect(() => {
    if (!enabled || !pageVisible) return;
    void loadSnapshot(rangeRef.current, true);
    const timer = window.setInterval(() => {
      if (!documentIsVisible()) return;
      void loadSnapshot(rangeRef.current, true);
    }, POLL_INTERVAL_MS);
    const refreshOnFocus = () => {
      if (documentIsVisible()) void loadSnapshot(rangeRef.current, true);
    };
    window.addEventListener("focus", refreshOnFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refreshOnFocus);
    };
  }, [enabled, pageVisible, loadSnapshot]);

  // Live press-state polling: 90 ms while the page is visible and collection is
  // enabled. A press -> release transition triggers one throttled silent
  // snapshot refresh so typing appears on the heatmap immediately.
  useEffect(() => {
    if (!enabled || !pageVisible) {
      pressedVksRef.current = [];
      hadPressedRef.current = false;
      setPressedVks((current) => (current.length === 0 ? current : []));
      return;
    }

    let cancelled = false;
    let inFlight = false;
    const pollPressed = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const next = await keyboardViewPressedKeys();
        if (cancelled) return;
        const previous = pressedVksRef.current;
        const changed =
          next.length !== previous.length || next.some((vk, index) => vk !== previous[index]);
        if (changed) {
          pressedVksRef.current = next;
          setPressedVks(next);
        }
        if (next.length > 0) {
          hadPressedRef.current = true;
        } else if (hadPressedRef.current) {
          hadPressedRef.current = false;
          const now = Date.now();
          if (now - lastReleaseRefreshAtRef.current >= RELEASE_REFRESH_THROTTLE_MS) {
            lastReleaseRefreshAtRef.current = now;
            void loadSnapshot(rangeRef.current, true);
          }
        }
      } catch {
        // Live press polling is best-effort; transient failures stay invisible.
      } finally {
        inFlight = false;
      }
    };

    void pollPressed();
    const timer = window.setInterval(() => void pollPressed(), PRESSED_POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      pressedVksRef.current = [];
      hadPressedRef.current = false;
    };
  }, [enabled, pageVisible, loadSnapshot]);

  return {
    snapshot,
    range,
    setRange,
    selectedVk,
    setSelectedVk,
    pressedVks,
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
