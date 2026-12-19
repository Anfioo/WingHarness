import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { emit, listen } from "@tauri-apps/api/event";
import { sidebarGet, sidebarSet, type SidebarConfig } from "@/commands";
import { appRoutes } from "@/lib/app-routes";
import { buildDefaultConfig, ensureLocalizedDefaults } from "@/lib/sidebar-config";

/**
 * The main window's sidebar layout, shared by every window.
 *
 * The manager window edits it and the main window draws it, but they are
 * separate documents, so neither can see the other's React state. Each keeps
 * one copy and a save tells the others to re-read through
 * {@link SIDEBAR_CHANGED_EVENT}.
 */

/** Emitted after a save, so every other window re-reads the layout. */
export const SIDEBAR_CHANGED_EVENT = "sidebar-state-changed";

interface SidebarStoreValue {
  loading: boolean;
  failed: boolean;
  config: SidebarConfig | null;
  /**
   * Replaces the layout and tells the other windows.
   *
   * The manager always sends the whole document, so a drag that moved one row
   * cannot leave two windows holding different halves of the change.
   */
  save: (config: SidebarConfig) => Promise<boolean>;
  /** Re-reads the layout from disk. */
  refresh: () => Promise<void>;
}

const SidebarContext = createContext<SidebarStoreValue | null>(null);

export function SidebarProvider({ children }: { children: ReactNode }) {
  const [config, setConfig] = useState<SidebarConfig | null>(null);

  const generation = useRef(0);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    const request = ++generation.current;
    setLoading(true);
    try {
      const stored = await sidebarGet();
      if (request !== generation.current) return;
      setFailed(false);
      if (stored) {
        // Older layouts have no built-in translations in the file. Fill them in
        // and write back once, so the manager can show every language mapping.
        const seeded = ensureLocalizedDefaults(structuredClone(stored));
        if (JSON.stringify(seeded) !== JSON.stringify(stored)) {
          await sidebarSet(seeded);
        }
        setConfig(seeded);
        return;
      }

      // First run of the new sidebar: the layout starts out as the built-in
      // pages in their groups. Plugins are placed from the manager.
      const initial = buildDefaultConfig(appRoutes);
      await sidebarSet(initial);
      if (request === generation.current) setConfig(initial);
    } catch (error) {
      if (request !== generation.current) return;
      setFailed(true);
      console.error("Failed to load the sidebar layout:", error);
    } finally {
      if (request === generation.current) setLoading(false);
    }
  }, []);

  const save = useCallback(async (next: SidebarConfig) => {
    await sidebarSet(next);
    generation.current++;
    setLoading(false);
    setFailed(false);
    setConfig(next);
    try {
      await emit(SIDEBAR_CHANGED_EVENT);
      return true;
    } catch (error) {
      console.error("Failed to notify other windows of sidebar changes:", error);
      return false;
    }
  }, []);

  useEffect(() => {
    void load();

    const unlisten = listen(SIDEBAR_CHANGED_EVENT, () => void load());
    return () => {
      unlisten.then((fn) => fn());
    };
  }, [load]);

  return (
    <SidebarContext.Provider value={{ config, loading, failed, save, refresh: load }}>
      {children}
    </SidebarContext.Provider>
  );
}

export function useSidebarStore(): SidebarStoreValue {
  const context = useContext(SidebarContext);
  if (!context) {
    throw new Error("useSidebarStore must be used within a SidebarProvider.");
  }
  return context;
}
