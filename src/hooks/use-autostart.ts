// State for the startup section of the Settings window.
//
// Loads the saved configuration together with the live status, and exposes one
// action per control. This hook is frozen for W1: the section only consumes it,
// and every call goes through the typed `autostart_*` wrappers.

import { useCallback, useEffect, useState } from "react";
import {
  autostartGet,
  autostartIsAdmin,
  autostartRepair,
  autostartRestartAsAdmin,
  autostartRunNow,
  autostartSet,
  autostartStatus,
  isAutostartError,
  type AutostartActionError,
  type AutostartConfig,
  type AutostartModule,
  type AutostartStatus,
} from "@/commands";

export type AutostartController = {
  /** Null until the first load lands, or when it failed. */
  config: AutostartConfig | null;
  status: AutostartStatus | null;
  loading: boolean;
  /** A save, a repair or a restart is in flight. */
  saving: boolean;
  /** The test run is in flight. */
  testing: boolean;
  loadError: boolean;
  actionError: AutostartActionError | null;
  reload: () => void;
  save: (next: AutostartConfig) => Promise<boolean>;
  setLaunchAtLogin: (value: boolean) => Promise<boolean>;
  setRunAsAdmin: (value: boolean) => Promise<boolean>;
  setModule: (module: Exclude<AutostartModule, "plugins">, value: boolean) => Promise<boolean>;
  setPlugin: (id: string, enabled: boolean) => Promise<boolean>;
  repair: () => Promise<boolean>;
  runNow: () => Promise<boolean>;
  restartAsAdmin: () => Promise<boolean>;
};

/**
 * Loads the startup configuration and status, and applies every change
 * immediately.
 *
 * A save replaces `config` and `status` only after the backend accepted it, so
 * a failed write leaves the controls showing what is still saved. The error
 * code is kept in `actionError` for the section to translate.
 */
export function useAutostart(): AutostartController {
  const [config, setConfig] = useState<AutostartConfig | null>(null);
  const [status, setStatus] = useState<AutostartStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [actionError, setActionError] = useState<AutostartActionError | null>(null);
  const [loadTicket, setLoadTicket] = useState(0);

  const reload = useCallback(() => setLoadTicket((ticket) => ticket + 1), []);

  useEffect(() => {
    let disposed = false;
    setLoading(true);
    setLoadError(false);

    Promise.all([autostartGet(), autostartStatus()])
      .then(([nextConfig, nextStatus]) => {
        if (disposed) return;
        setConfig(nextConfig);
        setStatus(nextStatus);
      })
      .catch((error: unknown) => {
        if (disposed) return;
        console.error("Failed to load the startup settings:", error);
        setLoadError(true);
      })
      .finally(() => {
        if (!disposed) setLoading(false);
      });

    return () => {
      disposed = true;
    };
  }, [loadTicket]);

  const applyView = useCallback((nextConfig: AutostartConfig, nextStatus: AutostartStatus) => {
    setConfig(nextConfig);
    setStatus(nextStatus);
  }, []);

  const save = useCallback(
    async (next: AutostartConfig) => {
      setSaving(true);
      setActionError(null);
      try {
        const view = await autostartSet(next);
        applyView(view.config, view.status);
        return true;
      } catch (error) {
        console.error("Failed to save the startup settings:", error);
        setActionError(isAutostartError(error) ? error.code : "unknown");
        return false;
      } finally {
        setSaving(false);
      }
    },
    [applyView]
  );

  const setLaunchAtLogin = useCallback(
    async (value: boolean) => {
      if (!config) return false;
      return save({ ...config, launchAtLogin: value });
    },
    [config, save]
  );

  const setRunAsAdmin = useCallback(
    async (value: boolean) => {
      if (!config) return false;
      return save({ ...config, runAsAdmin: value });
    },
    [config, save]
  );

  const setModule = useCallback(
    async (module: Exclude<AutostartModule, "plugins">, value: boolean) => {
      if (!config) return false;
      return save({ ...config, modules: { ...config.modules, [module]: value } });
    },
    [config, save]
  );

  const setPlugin = useCallback(
    async (id: string, enabled: boolean) => {
      if (!config) return false;
      const plugins = enabled
        ? config.modules.plugins.includes(id)
          ? config.modules.plugins
          : [...config.modules.plugins, id]
        : config.modules.plugins.filter((pluginId) => pluginId !== id);
      return save({ ...config, modules: { ...config.modules, plugins } });
    },
    [config, save]
  );

  const repair = useCallback(async () => {
    setSaving(true);
    setActionError(null);
    try {
      const view = await autostartRepair();
      applyView(view.config, view.status);
      return true;
    } catch (error) {
      console.error("Failed to repair the startup registration:", error);
      setActionError(isAutostartError(error) ? error.code : "unknown");
      return false;
    } finally {
      setSaving(false);
    }
  }, [applyView]);

  const runNow = useCallback(async () => {
    setTesting(true);
    setActionError(null);
    try {
      const view = await autostartRunNow();
      applyView(view.config, view.status);
      return true;
    } catch (error) {
      console.error("Failed to run the module startup:", error);
      setActionError(isAutostartError(error) ? error.code : "unknown");
      return false;
    } finally {
      setTesting(false);
    }
  }, [applyView]);

  const restartAsAdmin = useCallback(async () => {
    setActionError(null);
    try {
      // Already elevated: the relaunch would change nothing.
      if (await autostartIsAdmin()) return true;
      setSaving(true);
      await autostartRestartAsAdmin();
      return true;
    } catch (error) {
      console.error("Failed to restart as administrator:", error);
      setActionError(isAutostartError(error) ? error.code : "unknown");
      return false;
    } finally {
      setSaving(false);
    }
  }, []);

  return {
    config,
    status,
    loading,
    saving,
    testing,
    loadError,
    actionError,
    reload,
    save,
    setLaunchAtLogin,
    setRunAsAdmin,
    setModule,
    setPlugin,
    repair,
    runNow,
    restartAsAdmin,
  };
}
