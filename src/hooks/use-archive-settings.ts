// The archive page's settings, tool and integration state.
//
// The engine validates, persists and echoes the whole settings document back,
// so the hook always stores what the backend actually accepted. `error` is an
// i18n key (`archive.errors.*`).

import { useCallback, useEffect, useRef, useState } from "react";
import {
  archiveErrorKey,
  archiveIntegrationAssociate,
  archiveIntegrationSet,
  archiveIntegrationStatus,
  archiveSettingsGet,
  archiveSettingsSet,
  archiveToolStatus,
  type ArchiveIntegrationStatus,
  type ArchiveSettings,
  type ArchiveToolStatus,
} from "@/commands";

export type ArchiveSettingsStore = {
  settings: ArchiveSettings | null;
  tool: ArchiveToolStatus | null;
  integration: ArchiveIntegrationStatus | null;
  loading: boolean;
  error: string | null;
  reload(): Promise<void>;
  /** Resolves true when the patch was persisted; a failure leaves `error` set. */
  save(patch: Partial<ArchiveSettings>): Promise<boolean>;
  reprobe(): Promise<void>;
  setIntegration(enabled: boolean): Promise<void>;
  /** Register WingHarness as the default handler; null when the write failed. */
  associate(): Promise<ArchiveIntegrationStatus | null>;
};

export function useArchiveSettings(): ArchiveSettingsStore {
  const [settings, setSettings] = useState<ArchiveSettings | null>(null);
  const [tool, setTool] = useState<ArchiveToolStatus | null>(null);
  const [integration, setIntegrationStatus] = useState<ArchiveIntegrationStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  const settingsRef = useRef<ArchiveSettings | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const storeSettings = useCallback((next: ArchiveSettings) => {
    settingsRef.current = next;
    setSettings(next);
  }, []);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const [nextSettings, nextTool, nextIntegration] = await Promise.all([
        archiveSettingsGet(),
        archiveToolStatus(),
        archiveIntegrationStatus(),
      ]);
      if (!mounted.current) return;
      storeSettings(nextSettings);
      setTool(nextTool);
      setIntegrationStatus(nextIntegration);
      setError(null);
    } catch (failure) {
      if (!mounted.current) return;
      setError(archiveErrorKey(failure));
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [storeSettings]);

  const save = useCallback(
    async (patch: Partial<ArchiveSettings>): Promise<boolean> => {
      try {
        // Merge onto the persisted document rather than this component's
        // snapshot: another instance may have toggled the integration, or the
        // launch flow may have saved the default destination, since mount.
        const current = await archiveSettingsGet();
        const next = await archiveSettingsSet({ ...current, ...patch });
        if (!mounted.current) return false;
        storeSettings(next);
        setError(null);
        return true;
      } catch (failure) {
        if (!mounted.current) return false;
        setError(archiveErrorKey(failure));
        return false;
      }
    },
    [storeSettings]
  );

  const reprobe = useCallback(async () => {
    try {
      const next = await archiveToolStatus();
      if (!mounted.current) return;
      setTool(next);
      setError(null);
    } catch (failure) {
      if (!mounted.current) return;
      setError(archiveErrorKey(failure));
    }
  }, []);

  const setIntegration = useCallback(async (enabled: boolean) => {
    try {
      const status = await archiveIntegrationSet(enabled);
      if (!mounted.current) return;
      setIntegrationStatus(status);
      // The engine persists the desired state alongside the registry write, so
      // re-read both rather than guessing what it accepted.
      const [nextSettings, nextIntegration] = await Promise.all([
        archiveSettingsGet(),
        archiveIntegrationStatus(),
      ]);
      if (!mounted.current) return;
      settingsRef.current = nextSettings;
      setSettings(nextSettings);
      setIntegrationStatus(nextIntegration);
      setError(null);
    } catch (failure) {
      if (!mounted.current) return;
      setError(archiveErrorKey(failure));
    }
  }, []);

  const associate = useCallback(async () => {
    try {
      const status = await archiveIntegrationAssociate();
      // The action also turns the integration on and persists that, so both
      // documents are re-read rather than patched locally.
      const [nextSettings, nextIntegration] = await Promise.all([
        archiveSettingsGet(),
        archiveIntegrationStatus(),
      ]);
      if (!mounted.current) return status;
      settingsRef.current = nextSettings;
      setSettings(nextSettings);
      setIntegrationStatus(nextIntegration);
      setError(null);
      return status;
    } catch (failure) {
      if (!mounted.current) return null;
      setError(archiveErrorKey(failure));
      return null;
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  return {
    settings,
    tool,
    integration,
    loading,
    error,
    reload,
    save,
    reprobe,
    setIntegration,
    associate,
  };
}
