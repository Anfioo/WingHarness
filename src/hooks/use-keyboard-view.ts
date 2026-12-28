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
import { statsVkFromKeyEvent } from "@/lib/keyboard-view/vk";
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
const RELEASE_REFRESH_THROTTLE_MS = 600;

const SCROLL_KEYS = new Set([
  "Space",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "PageUp",
  "PageDown",
]);

function documentIsVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState === "visible";
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

/** State orchestration for the keyboard statistics page, including live pressed keys. */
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
  const pressedSetRef = useRef<Set<number>>(new Set());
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
      if (silent) {
        console.warn("Keyboard view silent snapshot refresh failed:", error);
      } else {
        setErrorKey(keyboardViewErrorKey(error));
      }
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

  const clearPressed = useCallback(() => {
    pressedSetRef.current = new Set();
    pressedVksRef.current = [];
    hadPressedRef.current = false;
    setPressedVks((current) => (current.length === 0 ? current : []));
  }, []);

  // Event-driven refresh: visibility changes, window focus/blur and cached-page
  // activation (handled by `pageVisible`) all refresh immediately instead of
  // waiting for the next poll. Blur clears the pressed set so a key held while
  // focus leaves can never stick on a keycap.
  useEffect(() => {
    const handleVisibility = () => {
      if (!mountedRef.current) return;
      if (documentIsVisible()) {
        void loadSnapshot(rangeRef.current, true);
      } else {
        clearPressed();
      }
    };
    const handleFocus = () => {
      if (!mountedRef.current) return;
      // Counts may have been flushed while the window was unfocused, so always
      // refresh on blur -> focus even when no key is currently held down.
      if (documentIsVisible()) void loadSnapshot(rangeRef.current, true);
    };
    const handleBlur = () => clearPressed();
    const handlePageHide = () => clearPressed();
    const handlePageShow = () => {
      if (!mountedRef.current) return;
      if (documentIsVisible()) void loadSnapshot(rangeRef.current, true);
    };
    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("focus", handleFocus);
    window.addEventListener("blur", handleBlur);
    window.addEventListener("pagehide", handlePageHide);
    window.addEventListener("pageshow", handlePageShow);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("focus", handleFocus);
      window.removeEventListener("blur", handleBlur);
      window.removeEventListener("pagehide", handlePageHide);
      window.removeEventListener("pageshow", handlePageShow);
    };
  }, [clearPressed, loadSnapshot]);

  // Keep the 3 s snapshot poll running whenever the page is active and visible.
  useEffect(() => {
    if (!enabled || !pageVisible) return;
    void loadSnapshot(rangeRef.current, true);
    const timer = window.setInterval(() => {
      if (!documentIsVisible()) return;
      void loadSnapshot(rangeRef.current, true);
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [enabled, pageVisible, loadSnapshot]);

  // Live press state from the page's own keyboard events: keydown lights the
  // keycap and keyup releases it, independent of whether global collection is
  // enabled or the hook is running. Auto-repeat keydowns are idempotent, and
  // blur / pagehide clear the set so a held key can never stick on a keycap.
  // A press -> all released transition triggers one throttled silent snapshot
  // refresh so typing appears on the heatmap right away.
  useEffect(() => {
    if (!pageVisible) {
      clearPressed();
      return;
    }

    const publishPressed = () => {
      const next = [...pressedSetRef.current].sort((a, b) => a - b);
      const previous = pressedVksRef.current;
      const changed =
        next.length !== previous.length || next.some((vk, index) => vk !== previous[index]);
      if (!changed) return;
      pressedVksRef.current = next;
      setPressedVks(next);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      const vk = statsVkFromKeyEvent(event);
      if (vk === null || pressedSetRef.current.has(vk)) return;
      pressedSetRef.current.add(vk);
      hadPressedRef.current = true;
      publishPressed();
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      const vk = statsVkFromKeyEvent(event);
      if (vk === null || !pressedSetRef.current.delete(vk)) return;
      publishPressed();
      if (pressedSetRef.current.size === 0 && hadPressedRef.current) {
        hadPressedRef.current = false;
        const now = Date.now();
        if (now - lastReleaseRefreshAtRef.current >= RELEASE_REFRESH_THROTTLE_MS) {
          lastReleaseRefreshAtRef.current = now;
          void loadSnapshot(rangeRef.current, true);
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("keyup", handleKeyUp, true);
    window.addEventListener("blur", clearPressed);
    window.addEventListener("pagehide", clearPressed);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("keyup", handleKeyUp, true);
      window.removeEventListener("blur", clearPressed);
      window.removeEventListener("pagehide", clearPressed);
      clearPressed();
    };
  }, [clearPressed, loadSnapshot, pageVisible]);

  // Prevent Space and arrow / page keys from scrolling the page while observing
  // the heatmap. Editable elements keep their normal input behaviour, and Space
  // on a regular button still activates it; keycap buttons are excluded so Space
  // lights up the keycap without toggling its selection.
  useEffect(() => {
    if (!enabled || !pageVisible) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !SCROLL_KEYS.has(event.code)) return;
      const target = event.target;
      if (isEditableTarget(target)) return;
      if (target instanceof HTMLElement && target.closest("button")) {
        if (event.code !== "Space") return;
        if (!target.closest("[data-keycap]")) return;
      }
      event.preventDefault();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [enabled, pageVisible]);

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
