import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { openUrl } from "@tauri-apps/plugin-opener";
import { REPO_URL } from "@/lib/app-meta";
import {
  ArrowRight,
  Check,
  CircleArrowUp,
  Copy,
  RotateCw,
  TriangleAlert,
  XIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { TitleBar } from "@/components/title-bar";
import { WindowFrame } from "@/components/window-frame";
import { PreviewPane } from "@/features/md-editor/preview/pane";
import { renderMarkdown } from "@/features/md-editor/preview/render";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useUpdater } from "@/hooks/use-updater";
import { formatBytes, formatSpeed } from "@/lib/moin/format";
import { updateErrorMessage } from "@/lib/updater";
import { toast } from "sonner";

function formatPublishedAt(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function getProgressPercent(progress: ReturnType<typeof useUpdater>["progress"]): number | null {
  if (!progress || progress.event !== "Progress") return null;
  const { downloaded = 0, contentLength } = progress.data ?? {};
  if (!contentLength || !Number.isFinite(contentLength) || contentLength <= 0) return null;
  if (!Number.isFinite(downloaded)) return null;
  return Math.min(100, Math.max(0, Math.round((downloaded / contentLength) * 100)));
}

function ErrorPanel({ title, message }: { title: string; message: string }) {
  const { t } = useAppTranslation();
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setCopied(false);
  }, [message]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(message);
      setCopied(true);
    } catch (error) {
      console.error("Failed to copy the update error:", error);
      toast.error(t("windowMenu.copyFailed"));
    }
  };

  return (
    <div
      role="alert"
      className="bg-muted/40 border-border/60 flex min-w-0 flex-col gap-2 rounded-md border p-3"
    >
      <div className="flex min-w-0 items-start gap-2">
        <TriangleAlert aria-hidden className="text-foreground mt-0.5 size-4 shrink-0" />
        <div className="min-w-0 flex-1 space-y-1">
          <p className="text-foreground text-sm font-semibold break-words">{title}</p>
          <pre className="text-foreground min-w-0 font-mono text-xs leading-relaxed [overflow-wrap:anywhere] break-words whitespace-pre-wrap select-text">
            {message}
          </pre>
        </div>
      </div>
      <Button variant="outline" size="sm" className="self-start" onClick={() => void copy()}>
        {copied ? <Check data-icon="inline-start" /> : <Copy data-icon="inline-start" />}
        {copied ? t("updater.errorCopied") : t("updater.copyError")}
      </Button>
    </div>
  );
}

/**
 * The update prompt as its own window: new version, publish date and release
 * notes, with "skip this version" beside the install button. A skipped version
 * stops the startup prompt until something newer is published.
 *
 * While a download runs, closing only hides the window: the download channel
 * and the relaunch-after-install live in this webview, and destroying it would
 * orphan both.
 */
export default function UpdatePage() {
  const { t } = useAppTranslation();
  const {
    update,
    availableVersion,
    downloading,
    cancelling,
    checking,
    checkingEndpoint,
    progress,
    installFailure: storedFailure,
    checkUpdate,
    installUpdate,
    cancelDownload,
    retryRestart,
    skipUpdate,
  } = useUpdater();
  const appWindow = useMemo(() => getCurrentWebviewWindow(), []);
  const [focused, setFocused] = useState(true);
  const [checkError, setCheckError] = useState<string | null>(null);
  const downloadingRef = useRef(downloading);
  const progressLabelId = useId();
  // Only metadata for the version the provider currently points at is valid;
  // a stale object from an earlier version must not mask a check or its error.
  const validUpdate =
    update && availableVersion && update.version === availableVersion ? update : null;
  // Installer and archive builds share their profile, but an installer retry
  // from a previous session never belongs in a manual download prompt.
  const installFailure = validUpdate?.manualDownload ? null : storedFailure;
  const displayedUpdate =
    validUpdate && !checking && !checkError && !installFailure ? validUpdate : null;
  const releaseNotes = displayedUpdate?.body ?? "";
  const releaseNotesHtml = useMemo(
    () => (releaseNotes ? renderMarkdown(releaseNotes, { docPath: null }) : ""),
    [releaseNotes]
  );

  useEffect(() => {
    downloadingRef.current = downloading;
  }, [downloading]);

  // Close = hide while downloading, destroy otherwise.
  useEffect(() => {
    const unlistenClose = appWindow.onCloseRequested(async (event) => {
      event.preventDefault();
      if (downloadingRef.current) {
        await appWindow.hide();
      } else {
        await appWindow.destroy();
      }
    });

    const unlistenFocus = appWindow.onFocusChanged(({ payload }) => setFocused(payload));

    return () => {
      unlistenClose.then((fn) => fn());
      unlistenFocus.then((fn) => fn());
    };
  }, [appWindow]);

  const hydrate = useCallback(async () => {
    setCheckError(null);
    const result = await checkUpdate({ force: true, openWindow: false });
    if (result.status === "error") {
      setCheckError(updateErrorMessage(result.error));
    }
  }, [checkUpdate]);

  // This window's provider starts empty — the check ran elsewhere. Whenever the
  // window is front and its update object does not match the latest known
  // version (freshly opened, or a newer release arrived while hidden), fetch
  // the metadata again. A version the user skipped still hydrates here so a
  // forced manual check finds the prompt ready.
  useEffect(() => {
    if (!focused || downloading) {
      return;
    }

    if (!availableVersion) {
      if (!update && !installFailure) {
        // Nothing left to show (the update vanished elsewhere): the window is
        // stale, so take it down.
        void appWindow.destroy();
      }
      return;
    }

    if (update?.version !== availableVersion) {
      void hydrate();
    }
  }, [appWindow, availableVersion, downloading, focused, hydrate, installFailure, update]);

  const openDownloads = async () => {
    try {
      await openUrl(`${REPO_URL}/releases/latest`);
    } catch (error) {
      toast.error(t("pluginPanel.openFailed", { message: updateErrorMessage(error) }));
    }
  };

  const handleInstall = async () => {
    try {
      await installUpdate();
    } catch (error) {
      // The provider records the phase and message for the inline error panel.
      console.error("Failed to install update:", error);
    }
  };

  const handleRestart = async () => {
    try {
      await retryRestart();
    } catch (error) {
      console.error("Failed to restart after update:", error);
    }
  };

  const handleCancelDownload = async () => {
    try {
      if (await cancelDownload()) {
        toast.info(t("updater.downloadCancelled"));
      }
    } catch (error) {
      console.error("Failed to cancel update download:", error);
      toast.error(t("updater.cancelFailed"));
    }
  };

  const handleSkip = () => {
    skipUpdate();
    void appWindow.hide();
  };

  const installing = progress?.event === "Finished";
  const progressPercent = getProgressPercent(progress);
  const targetVersion = validUpdate?.version ?? availableVersion ?? installFailure?.version ?? "";

  const footer = (() => {
    if (downloading) {
      if (installing) {
        return null;
      }
      return (
        <Button
          variant="outline"
          className="w-full"
          onClick={() => void handleCancelDownload()}
          disabled={cancelling}
        >
          <XIcon data-icon="inline-start" />
          {cancelling ? t("updater.cancelling") : t("updater.cancelDownload")}
        </Button>
      );
    }

    if (installFailure) {
      if (installFailure.phase === "restart") {
        return (
          <Button className="w-full" onClick={() => void handleRestart()}>
            <RotateCw data-icon="inline-start" />
            {t("updater.restartApp")}
          </Button>
        );
      }
      return (
        <Button className="w-full" onClick={() => void handleInstall()}>
          <RotateCw data-icon="inline-start" />
          {t("updater.retry")}
        </Button>
      );
    }

    if (checking || checkError || !validUpdate) {
      return (
        <Button
          variant="outline"
          className="w-full"
          onClick={() => void hydrate()}
          disabled={checking}
        >
          <RotateCw data-icon="inline-start" className={checking ? "animate-spin" : undefined} />
          {t("updater.retry")}
        </Button>
      );
    }

    // A dev build can check and read the notes, but it has no signed installer
    // to run, so neither action is offered.
    if (import.meta.env.DEV) {
      return null;
    }

    return (
      <div className="flex flex-col gap-2">
        <p className="text-muted-foreground text-center text-xs break-words">
          {validUpdate.manualDownload
            ? t("updater.manualDownloadNotice")
            : t("updater.installRestartNotice")}
        </p>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] gap-2">
          <Button variant="outline" onClick={handleSkip}>
            {t("updater.skipVersion")}
          </Button>
          {validUpdate.manualDownload ? (
            <Button onClick={() => void openDownloads()}>{t("updater.openDownloads")}</Button>
          ) : (
            <Button onClick={() => void handleInstall()}>{t("updater.installNow")}</Button>
          )}
        </div>
      </div>
    );
  })();

  return (
    <WindowFrame
      titleBar={
        <TitleBar
          title={t("updater.windowTitle")}
          showPin
          showMinimize={false}
          showMaximize={false}
        />
      }
      contentClassName="flex flex-1 flex-col overflow-hidden"
    >
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 py-5">
        <div
          tabIndex={0}
          className="focus-visible:outline-foreground flex min-h-24 min-w-0 flex-1 flex-col gap-4 overflow-y-auto rounded-sm focus-visible:outline-2 focus-visible:-outline-offset-2"
        >
          <div className="flex items-start gap-3">
            <div className="bg-primary/10 text-primary flex size-10 shrink-0 items-center justify-center rounded-lg">
              <CircleArrowUp className="size-5" />
            </div>
            <div className="min-w-0 flex-1">
              <h2 className="text-base font-semibold break-words">
                {t("updater.updateAvailable")}
              </h2>
              {displayedUpdate ? (
                <div className="mt-1 flex max-w-full flex-wrap items-center gap-1.5">
                  <Badge
                    variant="secondary"
                    className="max-w-full min-w-0 font-mono whitespace-normal"
                  >
                    <span className="min-w-0 [overflow-wrap:anywhere]">
                      v{displayedUpdate.currentVersion}
                    </span>
                  </Badge>
                  <span className="inline-flex max-w-full min-w-0 items-center gap-1.5">
                    <ArrowRight className="text-muted-foreground size-3.5 shrink-0" />
                    <Badge className="max-w-full min-w-0 font-mono whitespace-normal">
                      <span className="min-w-0 [overflow-wrap:anywhere]">
                        v{displayedUpdate.version}
                      </span>
                    </Badge>
                  </span>
                </div>
              ) : (
                (availableVersion || installFailure?.version) && (
                  <div className="mt-1 flex max-w-full min-w-0">
                    <Badge className="max-w-full min-w-0 font-mono whitespace-normal">
                      <span className="min-w-0 [overflow-wrap:anywhere]">
                        v{availableVersion ?? installFailure?.version}
                      </span>
                    </Badge>
                  </div>
                )
              )}
            </div>
          </div>

          {displayedUpdate && (displayedUpdate.date || displayedUpdate.endpoint) && (
            <div className="text-muted-foreground flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs">
              {displayedUpdate.date && (
                <span className="min-w-0 break-words">
                  {t("updater.publishedAt")}
                  {formatPublishedAt(displayedUpdate.date)}
                </span>
              )}
              {displayedUpdate.endpoint && (
                <span className="min-w-0 [overflow-wrap:anywhere] break-words">
                  {t("updater.source", { source: displayedUpdate.endpoint })}
                </span>
              )}
            </div>
          )}

          {downloading ? (
            <div className="flex min-w-0 flex-col gap-2">
              <p id={progressLabelId} role="status" className="text-sm font-medium break-words">
                {installing
                  ? t("updater.installingVersion", { version: targetVersion })
                  : t("updater.downloading")}
              </p>
              {!installing && (
                <>
                  <div
                    role="progressbar"
                    aria-labelledby={progressLabelId}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={progressPercent ?? undefined}
                  >
                    {progressPercent !== null && <Progress value={progressPercent} aria-hidden />}
                  </div>
                  <p className="text-muted-foreground flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-center text-xs tabular-nums">
                    {progressPercent !== null && <span>{progressPercent}%</span>}
                    {progress?.data?.downloaded != null && (
                      <span>
                        {t("updater.received", {
                          downloaded: formatBytes(progress.data.downloaded),
                        })}
                      </span>
                    )}
                    {(progress?.data?.speed ?? 0) > 0 && (
                      <span>{formatSpeed(progress?.data?.speed ?? 0)}</span>
                    )}
                  </p>
                  <p className="text-muted-foreground text-center text-xs break-words">
                    {t("updater.closeHidesDownload")}
                  </p>
                </>
              )}
            </div>
          ) : installFailure ? (
            <ErrorPanel
              key={`${installFailure.phase}-${installFailure.version}`}
              title={
                installFailure.phase === "restart"
                  ? t("updater.restartFailed")
                  : installFailure.phase === "install"
                    ? t("updater.installFailed")
                    : t("updater.downloadFailed")
              }
              message={installFailure.message}
            />
          ) : checkError ? (
            <ErrorPanel title={t("updater.checkFailed")} message={checkError} />
          ) : !validUpdate || checking ? (
            <p
              role="status"
              className="text-muted-foreground flex-1 text-center text-sm [overflow-wrap:anywhere] break-words"
            >
              {checkingEndpoint
                ? t("updater.checkingEndpoint", { endpoint: checkingEndpoint })
                : t("updater.checking")}
            </p>
          ) : displayedUpdate?.body ? (
            <div className="bg-muted flex min-w-0 flex-col gap-2 rounded-md p-3">
              <p className="text-sm font-semibold">{t("updater.releaseNotes")}</p>
              <div className="min-w-0 text-sm">
                <PreviewPane html={releaseNotesHtml} docPath={null} />
              </div>
            </div>
          ) : null}
        </div>

        {footer && <div className="shrink-0">{footer}</div>}
      </div>
    </WindowFrame>
  );
}
