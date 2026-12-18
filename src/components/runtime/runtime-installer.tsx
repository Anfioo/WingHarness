import { useCallback, useEffect, useId, useState } from "react";
import { open as pickFile } from "@tauri-apps/plugin-dialog";
import {
  Archive,
  Download,
  FolderOpen,
  Globe,
  Loader2,
  RefreshCw,
  TriangleAlert,
} from "lucide-react";
import { toast } from "sonner";
import {
  frpRuntimeImport,
  openPath,
  runtimeReadArchive,
  runtimeTarget,
  type RuntimeKind,
  type RuntimeTarget,
} from "@/commands";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/overlays";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { formatBytes, formatSpeed } from "@/lib/moin/format";
import {
  downloadArchive,
  extractArchive,
  writeArchiveFiles,
  type ArchiveSource,
  type RuntimeProgress,
} from "@/lib/runtime/install";
import { OFFICIAL_RUNTIME_URLS, runtimeBinaryName } from "@/lib/runtime/official";
import { cn } from "@/lib/utils";

export type RuntimeInstallerProps = {
  kind: RuntimeKind;
  title: string;
  description?: string;
  /** Marks the card as the fixed official entry (the FRP runtime tab). */
  official?: boolean;
  /** Shown when the host already knows the installed version. */
  version?: string | null;
  /** Extra line under the path, such as the FRP tab's non-deletable note. */
  hint?: string;
  onInstalled?: () => void | Promise<void>;
};

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Install or replace one runtime from an official archive, a custom URL, or a
 * local archive. The archive is downloaded by the moin engine, unpacked in the
 * webview, and written to disk by the runtime file bridge, so this card is the
 * same in Settings and in the Clash/FRP pages.
 */
export function RuntimeInstaller({
  kind,
  title,
  description,
  official,
  version,
  hint,
  onInstalled,
}: RuntimeInstallerProps) {
  const { t } = useAppTranslation();

  const [target, setTarget] = useState<RuntimeTarget | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<RuntimeProgress | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);
  const [urlOpen, setUrlOpen] = useState(false);
  const [url, setUrl] = useState("");
  const [urlError, setUrlError] = useState<string | null>(null);
  const urlId = useId();
  const urlDescId = `${urlId}-desc`;
  const urlErrorId = `${urlId}-error`;
  const progressLabelId = useId();

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setTarget(await runtimeTarget(kind));
      setLoadError(null);
    } catch (error) {
      // A failure is its own state: the old conclusion must not stand in for
      // the new probe, and the user has to be able to tell this apart from
      // "not installed".
      setLoadError(t("runtime.errors.statusFailed", { detail: messageOf(error) }));
    } finally {
      setLoading(false);
    }
  }, [kind, t]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const runInstall = async (
    load: () => Promise<ArchiveSource>,
    initial: "download" | "extract"
  ) => {
    if (busy) return;
    setInstallError(null);
    try {
      setBusy(
        initial === "download"
          ? { phase: "download", received: 0, total: null, speed: 0 }
          : { phase: "extract" }
      );
      const source = await load();
      setBusy({ phase: "extract" });
      const files = await extractArchive(source);
      const binary = runtimeBinaryName(kind);
      if (!files.some((file) => file.path.toLowerCase() === binary.toLowerCase())) {
        throw new Error(t("runtime.errors.binaryMissing", { binary }));
      }
      setBusy({ phase: "write", value: 0, done: 0, total: files.length });
      await writeArchiveFiles(kind, files, (value, done, total) =>
        setBusy({ phase: "write", value, done, total })
      );
      // An FRP runtime is only useful once it is in the workspace, so an
      // unpacked frpc is registered in the same action that installs it.
      if (kind === "frp") await frpRuntimeImport((await runtimeTarget("frp")).binary);
      await refresh();
      await onInstalled?.();
      toast.success(t("runtime.messages.installed", { name: title }));
    } catch (error) {
      // Keep the failure in the card so it stays readable after the transient
      // toast is gone, and leave the install buttons enabled to retry.
      setInstallError(t("runtime.errors.installFailed", { detail: messageOf(error) }));
    } finally {
      setBusy(null);
    }
  };

  const installOfficial = () =>
    void runInstall(
      () =>
        downloadArchive(OFFICIAL_RUNTIME_URLS[kind], (stats) =>
          setBusy({ phase: "download", ...stats })
        ),
      "download"
    );

  const installFromUrl = () => {
    const trimmed = url.trim();
    if (!/^https?:\/\//i.test(trimmed)) {
      setUrlError(t("runtime.errors.invalidUrl"));
      return;
    }
    setUrlOpen(false);
    setUrlError(null);
    void runInstall(
      () => downloadArchive(trimmed, (stats) => setBusy({ phase: "download", ...stats })),
      "download"
    );
  };

  const installFromArchive = async () => {
    const picked = await pickFile({
      multiple: false,
      directory: false,
      filters: [{ name: "Archive", extensions: ["7z", "zip"] }],
    });
    if (typeof picked !== "string") return;
    await runInstall(
      async () => ({ name: picked, bytes: await runtimeReadArchive(picked) }),
      "extract"
    );
  };

  const checking = loading;
  const unknown = !loading && loadError !== null;
  const installed = !checking && !unknown && (target?.installed ?? false);

  const percent = busy
    ? busy.phase === "download"
      ? busy.value !== undefined
        ? busy.value * 100
        : null
      : busy.phase === "write"
        ? busy.value * 100
        : null
    : null;

  const phaseLabel = busy
    ? busy.phase === "download"
      ? t("runtime.progress.download")
      : busy.phase === "extract"
        ? t("runtime.progress.extract")
        : t("runtime.progress.write")
    : null;

  return (
    <section className="border-border bg-card flex flex-col gap-3 rounded-lg border p-3">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="text-sm font-semibold">{title}</span>
        {official && <Badge variant="secondary">{t("runtime.official")}</Badge>}
        {checking ? (
          <Badge variant="outline">
            <Loader2 className="animate-spin" />
            {t("runtime.status.checking")}
          </Badge>
        ) : unknown ? (
          <Badge variant="outline">
            <TriangleAlert aria-hidden="true" />
            {t("runtime.status.unknown")}
          </Badge>
        ) : installed ? (
          <Badge className="border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400">
            {t("runtime.status.installed")}
          </Badge>
        ) : (
          <Badge variant="destructive">{t("runtime.status.missing")}</Badge>
        )}
        {installed && version && (
          <span className="text-muted-foreground text-xs">{t("runtime.version", { version })}</span>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <Button
            size="icon-xs"
            variant="outline"
            disabled={busy !== null || loading}
            onClick={() => void refresh()}
            aria-label={t("runtime.action.refresh")}
            title={t("runtime.action.refresh")}
          >
            <RefreshCw aria-hidden="true" className={cn(loading && "animate-spin")} />
          </Button>
          <Button
            size="xs"
            variant="outline"
            disabled={!target}
            onClick={() => target && void openPath(target.dir)}
            title={t("runtime.action.openDir")}
          >
            <FolderOpen aria-hidden="true" />
            {t("runtime.action.openDir")}
          </Button>
        </div>
      </div>

      {description && <p className="text-muted-foreground text-xs">{description}</p>}

      <p className="text-muted-foreground truncate font-mono text-xs" title={target?.binary}>
        {target?.binary ?? "—"}
      </p>

      {hint && <p className="text-muted-foreground text-xs">{hint}</p>}

      {busy && phaseLabel && (
        <div className="space-y-1.5" aria-busy="true">
          <div className="text-muted-foreground flex items-center justify-between gap-2 text-xs">
            <span id={progressLabelId} role="status" className="flex items-center gap-1.5">
              <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
              {phaseLabel}
            </span>
            {percent !== null && <span className="tabular-nums">{Math.round(percent)}%</span>}
            {busy.phase === "write" && (
              <span className="tabular-nums">
                {busy.done}/{busy.total}
              </span>
            )}
          </div>
          {percent !== null && (
            <Progress
              value={percent}
              aria-labelledby={progressLabelId}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(percent)}
            />
          )}
          {busy.phase === "download" && (
            <div className="text-muted-foreground flex items-center justify-between gap-2 text-xs tabular-nums">
              <span>
                {busy.total === null
                  ? t("runtime.progress.bytesUnknown", { received: formatBytes(busy.received) })
                  : t("runtime.progress.bytes", {
                      received: formatBytes(busy.received),
                      total: formatBytes(busy.total),
                    })}
              </span>
              {busy.speed > 0 && <span>{formatSpeed(busy.speed)}</span>}
            </div>
          )}
        </div>
      )}

      {loadError && (
        <p role="alert" className="text-foreground flex items-start gap-1.5 text-xs">
          <TriangleAlert aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0 break-words">{loadError}</span>
        </p>
      )}

      {installError && (
        <p role="alert" className="text-foreground flex items-start gap-1.5 text-xs">
          <TriangleAlert aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0 break-words">{installError}</span>
        </p>
      )}

      <Dialog open={urlOpen} onOpenChange={setUrlOpen}>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" disabled={busy !== null} onClick={() => void installOfficial()}>
            <Download aria-hidden="true" />
            {installed ? t("runtime.action.reinstall") : t("runtime.action.official")}
          </Button>
          <DialogTrigger asChild>
            <Button
              size="sm"
              variant="outline"
              disabled={busy !== null}
              onClick={() => setUrlError(null)}
            >
              <Globe aria-hidden="true" />
              {t("runtime.action.url")}
            </Button>
          </DialogTrigger>
          <Button
            size="sm"
            variant="outline"
            disabled={busy !== null}
            onClick={() => void installFromArchive()}
          >
            <Archive aria-hidden="true" />
            {t("runtime.action.archive")}
          </Button>
          <span className="text-muted-foreground text-xs">{t("runtime.hint.archive")}</span>
        </div>

        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="pe-8">{t("runtime.dialog.urlTitle")}</DialogTitle>
            <DialogDescription id={urlDescId}>
              {t("runtime.dialog.urlDescription", { binary: runtimeBinaryName(kind) })}
            </DialogDescription>
          </DialogHeader>
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              installFromUrl();
            }}
          >
            <div className="space-y-1.5">
              <Label htmlFor={urlId}>{t("runtime.dialog.urlLabel")}</Label>
              <Input
                id={urlId}
                value={url}
                placeholder={t("runtime.dialog.urlPlaceholder")}
                aria-invalid={urlError ? true : undefined}
                aria-describedby={urlError ? `${urlDescId} ${urlErrorId}` : urlDescId}
                onChange={(event) => {
                  setUrl(event.target.value);
                  setUrlError(null);
                }}
              />
              {urlError && (
                <p
                  id={urlErrorId}
                  role="alert"
                  className="text-foreground flex items-start gap-1.5 text-sm"
                >
                  <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                  <span className="min-w-0 break-words">{urlError}</span>
                </p>
              )}
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setUrlOpen(false)}>
                {t("runtime.dialog.cancel")}
              </Button>
              <Button type="submit">{t("runtime.dialog.install")}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </section>
  );
}
