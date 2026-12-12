import { useCallback, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { browser as browserCommands, type AppView, type LocalApp } from "@/commands";
import i18n from "@/i18n";

/**
 * The browser's local apps.
 *
 * `available` is only computed when the backend reads `apps.json`; this hook
 * does not poll the file system. A save or a remove answers with the whole list
 * and emits `browser:apps-changed`, so writes never trigger a re-read.
 */
export type BrowserApps = {
  apps: AppView[];
  /** The first read has not settled yet. */
  loading: boolean;
  /** How many entries point at a path that is gone, for the header notice. */
  missing: number;
  /** The copy a failed read is shown as, or `null` after a good read. */
  error: string | null;
  refresh: () => Promise<void>;
  /** Adds or updates one app; an empty `id` means a new one. */
  save: (app: LocalApp) => Promise<void>;
  remove: (id: string) => Promise<void>;
  /** Starts an app; a failure is thrown so the caller can toast it. */
  launch: (id: string) => Promise<void>;
};

/** How many entries no longer point at an existing file. */
export function countMissing(apps: readonly AppView[]): number {
  return apps.filter((view) => !view.available).length;
}

/** The copy a failed read is shown as; the raw error never reaches the UI. */
function errorMessage(error: unknown): string {
  const code = browserCommands.isBrowserError(error) ? error.code : "internal";
  return i18n.t(browserCommands.browserErrorKey(code));
}

export function useBrowserApps(): BrowserApps {
  const [apps, setApps] = useState<AppView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const view = await browserCommands.appsList();
      setApps(view.apps);
      setError(null);
    } catch (failure) {
      console.error("Failed to load browser apps:", failure);
      setError(errorMessage(failure));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // Listen before reading, so a write that lands during the first read is not
    // lost between the two.
    const unlisten = listen<{ apps: AppView[] }>(browserCommands.BROWSER_APPS_CHANGED, (event) => {
      setApps(event.payload.apps);
      setError(null);
    });

    void refresh();

    return () => {
      void unlisten.then((fn) => fn());
    };
  }, [refresh]);

  const save = useCallback(async (app: LocalApp) => {
    const view = await browserCommands.appsSave(app);
    setApps(view.apps);
  }, []);

  const remove = useCallback(async (id: string) => {
    const view = await browserCommands.appsRemove(id);
    setApps(view.apps);
  }, []);

  // Deliberately uncaught: `AppsView` maps the code and toasts it.
  const launch = useCallback(async (id: string) => {
    await browserCommands.appsLaunch(id);
  }, []);

  return {
    apps,
    loading,
    missing: countMissing(apps),
    error,
    refresh,
    save,
    remove,
    launch,
  };
}
