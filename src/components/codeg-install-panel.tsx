import { useCallback, useId, useState } from "react";
import { Download, FolderOpen, Loader2, RefreshCw, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { openPath, type CodegInstall, type CodegMode, type CodegRelease } from "@/commands";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { useAppTranslation } from "@/hooks/use-app-translation";
import {
  checkCodegRelease,
  installCodegServer,
  type CodegInstallProgress,
} from "@/lib/codeg/install";
import { formatBytes, formatSpeed } from "@/lib/moin/format";

export type CodegInstallPanelProps = {
  /** The archive as it stands on disk. */
  install: CodegInstall;
  /** The page's own mode, so the panel can warn about a running server. */
  mode: CodegMode;
  /** Whether the server is up; an install has to stop it first. */
  running: boolean;
  /**
   * Where the panel is shown: the Codeg page installs and starts its own
   * server, while the settings window only hands back to the page.
   */
  context?: "page" | "settings";
  /** Stops the server before an install replaces the folder it runs from. */
  onBeforeInstall?: () => Promise<void>;
  /** Called with the new state once an install finished. */
  onInstalled?: (install: CodegInstall) => void | Promise<void>;
};

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The install half of production Codeg: which archive is on disk, and the button
 * that puts the newest one there.
 *
 * Shared by the settings partition and by the Codeg page's "not installed"
 * panel, because the two are the same question asked from two places — the page
 * has to be able to install itself, and the settings partition has to be able to
 * update what the page runs.
 */
export function CodegInstallPanel({
  install,
  mode,
  running,
  context = "settings",
  onBeforeInstall,
  onInstalled,
}: CodegInstallPanelProps) {
  const { t } = useAppTranslation();

  const [release, setRelease] = useState<CodegRelease | null>(null);
  const [checking, setChecking] = useState(false);
  const [progress, setProgress] = useState<CodegInstallProgress | null>(null);
  // Stopping a running server is its own step, not part of unpacking.
  const [preparing, setPreparing] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [failureKind, setFailureKind] = useState<"check" | "install" | null>(null);
  const progressLabelId = useId();

  const busy = progress !== null || preparing;

  const check = useCallback(async () => {
    setChecking(true);
    // A re-check withdraws the previous candidate and its conclusion before
    // asking again; only the archive on disk stays on screen.
    setRelease(null);
    setFailure(null);
    setFailureKind(null);
    try {
      setRelease(await checkCodegRelease());
    } catch (error) {
      console.error("Failed to check the Codeg release:", error);
      setFailureKind("check");
      setFailure(messageOf(error));
    } finally {
      setChecking(false);
    }
  }, []);

  const installRelease = async (target: CodegRelease) => {
    if (busy || checking) return;
    setFailure(null);
    setFailureKind(null);
    try {
      if (running) {
        setPreparing(true);
        try {
          await onBeforeInstall?.();
        } finally {
          setPreparing(false);
        }
      }
      setProgress({ phase: "download", received: 0, total: null, speed: 0 });
      const next = await installCodegServer(target, setProgress);
      await onInstalled?.(next);
      setRelease(null);
      toast.success(t("codeg.settings.install.installedToast", { version: next.version ?? "" }));
    } catch (error) {
      console.error("Failed to install codeg-server:", error);
      setFailureKind("install");
      setFailure(messageOf(error));
    } finally {
      setPreparing(false);
      setProgress(null);
    }
  };

  const phaseLabel = progress
    ? progress.phase === "download"
      ? t("codeg.settings.install.downloading")
      : progress.phase === "extract"
        ? t("codeg.settings.install.unpacking")
        : t("codeg.settings.install.writing")
    : null;

  const percent = progress
    ? progress.phase === "download"
      ? progress.value !== undefined
        ? progress.value * 100
        : null
      : progress.phase === "write"
        ? progress.value * 100
        : null
    : null;

  // A manifest that names the installed version has nothing to offer; anything
  // else — a different version, or nothing installed at all — is one download.
  const installable =
    release !== null && !checking && (!install.installed || release.updateAvailable);

  return (
    <div className="space-y-3">
      <div className="bg-muted/40 flex flex-wrap items-center gap-2 rounded-lg p-3 text-sm">
        {install.installed ? (
          <Badge className="border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400">
            {t("codeg.settings.install.present")}
          </Badge>
        ) : (
          <Badge variant="destructive">{t("codeg.settings.install.missing")}</Badge>
        )}
        {install.installed && install.version && (
          <span className="text-muted-foreground font-mono text-xs">{install.version}</span>
        )}
        {install.tag && (
          <span className="text-muted-foreground font-mono text-[11px]">{install.tag}</span>
        )}
        <div className="ms-auto flex flex-wrap items-center gap-2">
          <Button
            size="xs"
            variant="outline"
            disabled={busy || checking}
            onClick={() => void check()}
          >
            {checking ? <Loader2 aria-hidden="true" className="animate-spin" /> : <RefreshCw />}
            {t("codeg.settings.install.check")}
          </Button>
          {install.installed && (
            <Button
              size="xs"
              variant="outline"
              onClick={() => void openPath(install.dir)}
              title={t("codeg.settings.install.openFolder")}
            >
              <FolderOpen />
              {t("codeg.settings.install.openFolder")}
            </Button>
          )}
        </div>
      </div>

      {checking && (
        <p role="status" className="text-muted-foreground flex items-center gap-1.5 text-xs">
          <Loader2 aria-hidden="true" className="size-3.5 shrink-0 animate-spin" />
          {t("codeg.settings.install.checking")}
        </p>
      )}

      {release && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-muted-foreground min-w-0 [overflow-wrap:anywhere]">
            {t("codeg.settings.install.latest", {
              version: release.version,
              endpoint: release.endpoint,
            })}
          </span>
          {installable ? (
            <Button
              size="xs"
              disabled={busy || checking}
              onClick={() => void installRelease(release)}
            >
              <Download />
              {install.installed
                ? t("codeg.settings.install.updateAction", { version: release.version })
                : t("codeg.settings.install.installAction", { version: release.version })}
            </Button>
          ) : (
            <span className="text-emerald-600 dark:text-emerald-400">
              {t("codeg.settings.install.upToDate")}
            </span>
          )}
        </div>
      )}

      {preparing && (
        <p role="status" className="text-muted-foreground flex items-center gap-1.5 text-xs">
          <Loader2 aria-hidden="true" className="size-3.5 shrink-0 animate-spin" />
          {t("codeg.settings.install.preparing")}
        </p>
      )}

      {progress && phaseLabel && (
        <div className="space-y-1.5">
          <div className="text-muted-foreground flex items-center gap-2 text-xs">
            <span id={progressLabelId} role="status" className="flex min-w-0 items-center gap-1.5">
              <Loader2 aria-hidden="true" className="size-3.5 shrink-0 animate-spin" />
              {phaseLabel}
            </span>
            {(percent !== null || progress.phase === "write") && (
              <span className="ms-auto flex shrink-0 items-center gap-2 text-right tabular-nums">
                {percent !== null && <span>{Math.round(percent)}%</span>}
                {progress.phase === "write" && (
                  <span>
                    {progress.done}/{progress.total}
                  </span>
                )}
              </span>
            )}
          </div>
          {percent !== null && (
            <div
              role="progressbar"
              aria-labelledby={progressLabelId}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(percent)}
            >
              <Progress value={percent} aria-hidden="true" />
            </div>
          )}
          {progress.phase === "download" && (
            <div className="text-muted-foreground flex items-center justify-between gap-2 text-xs tabular-nums">
              <span className="min-w-0 [overflow-wrap:anywhere]">
                {progress.total === null
                  ? t("codeg.settings.install.bytesUnknown", {
                      received: formatBytes(progress.received),
                    })
                  : t("codeg.settings.install.bytes", {
                      received: formatBytes(progress.received),
                      total: formatBytes(progress.total),
                    })}
              </span>
              {progress.speed > 0 && (
                <span className="shrink-0 text-right">{formatSpeed(progress.speed)}</span>
              )}
            </div>
          )}
        </div>
      )}

      {failure && (
        <div role="alert" className="w-full min-w-0 space-y-1.5">
          <p className="flex items-center gap-1.5 text-xs font-medium">
            <TriangleAlert
              aria-hidden="true"
              className="size-3.5 shrink-0 text-red-600 dark:text-red-400"
            />
            {failureKind === "check"
              ? t("codeg.settings.install.checkFailedTitle")
              : t("codeg.settings.install.installFailedTitle")}
          </p>
          <p
            tabIndex={0}
            className="bg-muted text-foreground focus-visible:outline-foreground max-h-40 overflow-auto rounded-md p-3 text-left font-mono text-xs [overflow-wrap:anywhere] whitespace-pre-wrap select-text focus-visible:outline-2 focus-visible:outline-offset-2"
          >
            {failure}
          </p>
        </div>
      )}

      <div className="space-y-1 text-xs">
        <p className="text-muted-foreground">{t("codeg.settings.install.staticDir")}</p>
        <p
          tabIndex={0}
          title={install.staticDir || undefined}
          className="focus-visible:outline-foreground rounded-sm font-mono break-all select-text focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          {install.staticDir || "—"}
        </p>
        <p className="text-muted-foreground">{t("codeg.settings.install.serverPath")}</p>
        <p
          tabIndex={0}
          title={install.serverPath || undefined}
          className="focus-visible:outline-foreground rounded-sm font-mono break-all select-text focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          {install.serverPath || "—"}
        </p>
        <p className="text-muted-foreground">{t("codeg.settings.install.hint")}</p>
        {context === "settings" && !install.installed && (
          <p className="text-muted-foreground">
            {mode === "installed"
              ? t("codeg.settings.install.missingHint")
              : t("codeg.settings.install.missingHintDev")}
          </p>
        )}
      </div>
    </div>
  );
}
