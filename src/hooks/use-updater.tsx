import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import { cancelUpdateDownload, downloadAndInstallUpdate, isUpdateDownloadActive } from "@/commands";
import type { UpdateInstallResult, UpdateProgress } from "@/commands";
import { checkForUpdates, updateErrorMessage } from "@/lib/updater";
import type { UpdateCheckResult, UpdateInfo } from "@/lib/updater";
import { createWindow } from "@/lib/window";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { relaunch } from "@tauri-apps/plugin-process";
import { listen } from "@tauri-apps/api/event";
import i18n from "@/i18n";

const AVAILABLE_VERSION_STORAGE_KEY = "wingharness-updater-available-version";
const AVAILABLE_UPDATE_STORAGE_KEY = "wingharness-updater-available-update";
const SKIPPED_VERSION_STORAGE_KEY = "wingharness-updater-skipped-version";
const DOWNLOAD_ACTIVE_STORAGE_KEY = "wingharness-updater-download-active";
const DOWNLOAD_PROGRESS_STORAGE_KEY = "wingharness-updater-download-progress";
const INSTALL_FAILURE_STORAGE_KEY = "wingharness-updater-install-failure";

export const UPDATE_WINDOW_LABEL = "update";

export type UpdateInstallPhase = "download" | "install" | "restart";

export interface UpdateInstallFailure {
  version: string;
  phase: UpdateInstallPhase;
  message: string;
}

function readStoredProgress(): UpdateProgress | null {
  const value = localStorage.getItem(DOWNLOAD_PROGRESS_STORAGE_KEY);
  if (!value) return null;

  try {
    return JSON.parse(value) as UpdateProgress;
  } catch {
    localStorage.removeItem(DOWNLOAD_PROGRESS_STORAGE_KEY);
    return null;
  }
}

function readStoredInstallFailure(): UpdateInstallFailure | null {
  const value = localStorage.getItem(INSTALL_FAILURE_STORAGE_KEY);
  if (!value) return null;

  try {
    const parsed = JSON.parse(value) as Partial<UpdateInstallFailure>;
    if (
      typeof parsed.version !== "string" ||
      typeof parsed.message !== "string" ||
      (parsed.phase !== "download" && parsed.phase !== "install" && parsed.phase !== "restart")
    ) {
      localStorage.removeItem(INSTALL_FAILURE_STORAGE_KEY);
      return null;
    }
    return parsed as UpdateInstallFailure;
  } catch {
    localStorage.removeItem(INSTALL_FAILURE_STORAGE_KEY);
    return null;
  }
}

/**
 * The metadata from the check that opened the update window.
 *
 * The window is its own webview, so without this it would run the whole check
 * again — GitHub, then Cloudflare — just to render what the first window
 * already fetched. Stored next to the version so every window shows the same
 * result and no second round trip happens.
 */
function readStoredUpdate(): UpdateInfo | null {
  const version = localStorage.getItem(AVAILABLE_VERSION_STORAGE_KEY);
  const value = localStorage.getItem(AVAILABLE_UPDATE_STORAGE_KEY);
  if (!version || !value) return null;

  try {
    const info = JSON.parse(value) as UpdateInfo;
    if (info.version !== version) return null;
    return info;
  } catch {
    localStorage.removeItem(AVAILABLE_UPDATE_STORAGE_KEY);
    return null;
  }
}

/**
 * The standalone window the update prompt lives in. Opening is idempotent — an
 * existing (possibly hidden) window is shown and focused instead.
 */
function openUpdateWindow() {
  void createWindow(UPDATE_WINDOW_LABEL, {
    title: i18n.t("updater.windowTitle"),
    url: "/update",
    width: 480,
    height: 600,
    minWidth: 420,
    minHeight: 460,
    resizable: true,
    maximizable: false,
    decorations: false,
    transparent: true,
    shadow: false,
    parent: "main",
  });
}

export interface CheckUpdateOptions {
  /** Prompt even when this exact version was skipped (used by manual checks). */
  force?: boolean;
  /** Open the update window when the check finds a version worth prompting for. */
  openWindow?: boolean;
}

interface UpdaterContextValue {
  update: UpdateInfo | null;
  availableVersion: string | null;
  skippedVersion: string | null;
  hasUpdate: boolean;
  checking: boolean;
  /** The mirror the running check is talking to, `null` outside a check. */
  checkingEndpoint: string | null;
  downloading: boolean;
  cancelling: boolean;
  progress: UpdateProgress | null;
  installFailure: UpdateInstallFailure | null;
  clearInstallFailure: () => void;
  retryRestart: () => Promise<void>;
  checkUpdate: (options?: CheckUpdateOptions) => Promise<UpdateCheckResult>;
  installUpdate: () => Promise<UpdateInstallResult | null>;
  cancelDownload: () => Promise<boolean>;
  skipUpdate: () => void;
  openUpdateWindow: () => void;
}

const UpdaterContext = createContext<UpdaterContextValue | null>(null);

export function UpdaterProvider({ children }: { children: ReactNode }) {
  const [update, setUpdate] = useState<UpdateInfo | null>(readStoredUpdate);
  const [availableVersion, setAvailableVersion] = useState<string | null>(() =>
    localStorage.getItem(AVAILABLE_VERSION_STORAGE_KEY)
  );
  const [skippedVersion, setSkippedVersion] = useState<string | null>(() =>
    localStorage.getItem(SKIPPED_VERSION_STORAGE_KEY)
  );
  const [checking, setChecking] = useState(false);
  const [checkingEndpoint, setCheckingEndpoint] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(
    () => localStorage.getItem(DOWNLOAD_ACTIVE_STORAGE_KEY) === "true"
  );
  const [cancelling, setCancelling] = useState(false);
  const [progress, setProgress] = useState<UpdateProgress | null>(readStoredProgress);
  const [installFailure, setInstallFailure] = useState<UpdateInstallFailure | null>(
    readStoredInstallFailure
  );
  const pendingCheck = useRef<Promise<UpdateCheckResult> | null>(null);
  // Download progress arrives as chunk lengths; the cumulative total and the
  // speed are derived here so the window can show more than a percentage.
  const downloadedRef = useRef(0);
  const speedSampleRef = useRef<{ at: number; bytes: number } | null>(null);
  const speedRef = useRef(0);
  const installPhaseRef = useRef<"download" | "install">("download");
  const setInstallPhase = useCallback((phase: "download" | "install") => {
    installPhaseRef.current = phase;
  }, []);
  // Capturing skippedVersion in the check callback would rebuild it on every
  // skip; reading through the ref keeps one stable callback instead.
  const skippedVersionRef = useRef(skippedVersion);

  useEffect(() => {
    const handleStorage = (event: StorageEvent) => {
      if (event.key === AVAILABLE_VERSION_STORAGE_KEY) {
        setAvailableVersion(event.newValue);
        setUpdate(readStoredUpdate());
      } else if (event.key === AVAILABLE_UPDATE_STORAGE_KEY) {
        setUpdate(readStoredUpdate());
      } else if (event.key === SKIPPED_VERSION_STORAGE_KEY) {
        setSkippedVersion(event.newValue);
        skippedVersionRef.current = event.newValue;
      } else if (event.key === DOWNLOAD_ACTIVE_STORAGE_KEY) {
        setDownloading(event.newValue === "true");
      } else if (event.key === DOWNLOAD_PROGRESS_STORAGE_KEY) {
        setProgress(readStoredProgress());
      } else if (event.key === INSTALL_FAILURE_STORAGE_KEY) {
        setInstallFailure(readStoredInstallFailure());
      }
    };

    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, []);

  const storeAvailableVersion = useCallback((version: string | null) => {
    setAvailableVersion(version);
    if (version) {
      localStorage.setItem(AVAILABLE_VERSION_STORAGE_KEY, version);
    } else {
      localStorage.removeItem(AVAILABLE_VERSION_STORAGE_KEY);
    }
  }, []);

  const storeUpdateInfo = useCallback((info: UpdateInfo | null) => {
    setUpdate(info);
    if (info) {
      localStorage.setItem(AVAILABLE_UPDATE_STORAGE_KEY, JSON.stringify(info));
    } else {
      localStorage.removeItem(AVAILABLE_UPDATE_STORAGE_KEY);
    }
  }, []);

  const storeDownloading = useCallback((active: boolean) => {
    setDownloading(active);
    if (active) {
      localStorage.setItem(DOWNLOAD_ACTIVE_STORAGE_KEY, "true");
    } else {
      localStorage.removeItem(DOWNLOAD_ACTIVE_STORAGE_KEY);
    }
  }, []);

  const storeProgress = useCallback((nextProgress: UpdateProgress | null) => {
    setProgress(nextProgress);
    if (nextProgress) {
      localStorage.setItem(DOWNLOAD_PROGRESS_STORAGE_KEY, JSON.stringify(nextProgress));
    } else {
      localStorage.removeItem(DOWNLOAD_PROGRESS_STORAGE_KEY);
    }
  }, []);

  const storeInstallFailure = useCallback((failure: UpdateInstallFailure | null) => {
    setInstallFailure(failure);
    if (failure) {
      localStorage.setItem(INSTALL_FAILURE_STORAGE_KEY, JSON.stringify(failure));
    } else {
      localStorage.removeItem(INSTALL_FAILURE_STORAGE_KEY);
    }
  }, []);

  // A failure belongs to one version; a newly found version clears it.
  useEffect(() => {
    if (availableVersion && installFailure && installFailure.version !== availableVersion) {
      storeInstallFailure(null);
    }
  }, [availableVersion, installFailure, storeInstallFailure]);

  useEffect(() => {
    void isUpdateDownloadActive()
      .then(storeDownloading)
      .catch((error) => console.error("Failed to read update download status:", error));
  }, [storeDownloading]);

  // The backend announces each endpoint before trying it, so the check spinner
  // can name the mirror it is actually waiting on.
  useEffect(() => {
    const pending = listen<string | null>("updater:checking", ({ payload }) =>
      setCheckingEndpoint(payload)
    );
    return () => {
      void pending.then((unlisten) => unlisten());
    };
  }, []);

  const checkUpdate = useCallback(
    (options?: CheckUpdateOptions): Promise<UpdateCheckResult> => {
      if (pendingCheck.current) {
        return pendingCheck.current;
      }

      const { force = false, openWindow = true } = options ?? {};
      setChecking(true);
      setCheckingEndpoint(null);
      const request = checkForUpdates();
      pendingCheck.current = request;

      void request
        .then((result) => {
          if (result.status === "available") {
            // Version first, then the metadata: a window receiving the storage
            // events can only pair them when both keys are already there.
            storeAvailableVersion(result.update.version);
            storeUpdateInfo(result.update);
            if (openWindow && (force || result.update.version !== skippedVersionRef.current)) {
              openUpdateWindow();
            }
          } else if (result.status === "up-to-date") {
            storeUpdateInfo(null);
            storeAvailableVersion(null);
            storeInstallFailure(null);
          }
          storeProgress(null);
        })
        .finally(() => {
          pendingCheck.current = null;
          setChecking(false);
          setCheckingEndpoint(null);
        });

      return request;
    },
    [storeAvailableVersion, storeInstallFailure, storeUpdateInfo, storeProgress]
  );

  const handleProgress = useCallback(
    (event: UpdateProgress) => {
      const now = performance.now();
      if (event.event === "Started") {
        setInstallPhase("download");
        downloadedRef.current = 0;
        speedRef.current = 0;
        speedSampleRef.current = { at: now, bytes: 0 };
      } else if (event.event === "Progress") {
        setInstallPhase("download");
        downloadedRef.current += event.data?.chunkLength ?? 0;
        const last = speedSampleRef.current;
        if (last && now - last.at >= 250) {
          const instant = ((downloadedRef.current - last.bytes) * 1000) / (now - last.at);
          speedRef.current =
            speedRef.current > 0 ? speedRef.current * 0.6 + instant * 0.4 : instant;
          speedSampleRef.current = { at: now, bytes: downloadedRef.current };
        }
      } else {
        setInstallPhase("install");
      }

      setProgress((current) => {
        let next: UpdateProgress;
        if (event.event === "Started") {
          next = { ...event, data: { ...event.data, downloaded: 0, speed: 0 } };
        } else if (event.event === "Progress") {
          next = {
            ...event,
            data: {
              ...event.data,
              contentLength: current?.data?.contentLength,
              downloaded: downloadedRef.current,
              speed: speedRef.current,
            },
          };
        } else {
          next = {
            ...event,
            data: {
              contentLength: current?.data?.contentLength,
              downloaded: current?.data?.downloaded,
              speed: current?.data?.speed,
            },
          };
        }

        localStorage.setItem(DOWNLOAD_PROGRESS_STORAGE_KEY, JSON.stringify(next));
        return next;
      });
    },
    [setInstallPhase]
  );

  const installUpdate = useCallback(async () => {
    if (!update || update.manualDownload || downloading) {
      return null;
    }

    storeInstallFailure(null);
    storeDownloading(true);
    storeProgress(null);
    downloadedRef.current = 0;
    speedRef.current = 0;
    speedSampleRef.current = null;
    setInstallPhase("download");
    try {
      let result: UpdateInstallResult;
      try {
        result = await downloadAndInstallUpdate(handleProgress);
      } catch (error) {
        storeInstallFailure({
          version: update.version,
          phase: installPhaseRef.current === "install" ? "install" : "download",
          message: updateErrorMessage(error),
        });
        throw error;
      }
      if (result === "installed") {
        storeUpdateInfo(null);
        storeAvailableVersion(null);
        try {
          await relaunch();
        } catch (error) {
          storeInstallFailure({
            version: update.version,
            phase: "restart",
            message: updateErrorMessage(error),
          });
          throw error;
        }
      } else if (result === "up-to-date") {
        storeUpdateInfo(null);
        storeAvailableVersion(null);
      } else {
        storeProgress(null);
      }
      return result;
    } finally {
      storeDownloading(false);
      setCancelling(false);
    }
  }, [
    downloading,
    handleProgress,
    storeAvailableVersion,
    storeInstallFailure,
    storeUpdateInfo,
    storeDownloading,
    storeProgress,
    update,
    setInstallPhase,
  ]);

  const clearInstallFailure = useCallback(() => {
    storeInstallFailure(null);
  }, [storeInstallFailure]);

  const retryRestart = useCallback(async () => {
    const version = installFailure?.version ?? update?.version ?? availableVersion;
    try {
      await relaunch();
    } catch (error) {
      if (version) {
        storeInstallFailure({
          version,
          phase: "restart",
          message: updateErrorMessage(error),
        });
      }
      throw error;
    }
  }, [availableVersion, installFailure, storeInstallFailure, update]);

  const cancelDownload = useCallback(async () => {
    if (!downloading || cancelling) {
      return false;
    }

    setCancelling(true);
    try {
      return await cancelUpdateDownload();
    } finally {
      setCancelling(false);
    }
  }, [cancelling, downloading]);

  const skipUpdate = useCallback(() => {
    const version = update?.version ?? availableVersion;
    if (!version) {
      return;
    }

    setSkippedVersion(version);
    skippedVersionRef.current = version;
    localStorage.setItem(SKIPPED_VERSION_STORAGE_KEY, version);
  }, [availableVersion, update]);

  const value = useMemo(
    () => ({
      update,
      availableVersion,
      skippedVersion,
      hasUpdate: availableVersion !== null,
      checking,
      checkingEndpoint,
      downloading,
      cancelling,
      progress,
      installFailure,
      clearInstallFailure,
      retryRestart,
      checkUpdate,
      installUpdate,
      cancelDownload,
      skipUpdate,
      openUpdateWindow,
    }),
    [
      update,
      availableVersion,
      skippedVersion,
      checking,
      checkingEndpoint,
      downloading,
      cancelling,
      progress,
      installFailure,
      clearInstallFailure,
      retryRestart,
      checkUpdate,
      installUpdate,
      cancelDownload,
      skipUpdate,
    ]
  );

  return <UpdaterContext.Provider value={value}>{children}</UpdaterContext.Provider>;
}

export function useUpdater() {
  const context = useContext(UpdaterContext);
  if (!context) {
    throw new Error("useUpdater must be used inside UpdaterProvider");
  }

  return context;
}

/**
 * Manual "Check for Updates" (the About window's button). Unlike the startup
 * check it forces the prompt even for a skipped version — the user asked.
 */
export function useManualUpdateCheck() {
  const { checkUpdate, checking, checkingEndpoint, downloading, openUpdateWindow } = useUpdater();
  const [showNoUpdate, setShowNoUpdate] = useState(false);
  const { t } = useAppTranslation();

  const handleCheckUpdate = useCallback(async () => {
    setShowNoUpdate(false);

    if (downloading) {
      openUpdateWindow();
      return;
    }

    const result = await checkUpdate({ force: true });

    if (result.status === "up-to-date") {
      setShowNoUpdate(true);
      return;
    }

    if (result.status === "error") {
      toast.error(t("updater.checkFailed"), { description: updateErrorMessage(result.error) });
    }
  }, [checkUpdate, downloading, openUpdateWindow, t]);

  return {
    checkUpdate: handleCheckUpdate,
    checking,
    checkingEndpoint,
    downloading,
    showNoUpdate,
    dismissNoUpdate: () => setShowNoUpdate(false),
  };
}
