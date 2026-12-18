import { useCallback, useEffect, useState } from "react";
import { emit } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { relaunch } from "@tauri-apps/plugin-process";
import { toast } from "sonner";
import {
  ArrowRight,
  Archive,
  Check,
  Database,
  FolderOpen,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  TriangleAlert,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { openVaultWindow } from "@/lib/vault-window";
import { openBackupWindow } from "@/lib/backup-window";
import {
  CONFIG_CHANGED_EVENT,
  getConfig,
  saveConfig,
  setDataDir,
  type ConfigView,
} from "@/commands";

/**
 * Where the app keeps everything it persists — plugins, logs, caches, and the
 * config file — and the pointer file that can move that directory elsewhere.
 *
 * Unlike the other settings sections this one does not go through
 * `useConfigDraft`: the target is a single pointer file, not the `Config`
 * document, and it only takes effect after a restart. So it loads and saves on
 * its own, and shows a restart prompt while the running directory is behind.
 */
export function DataSection() {
  const { t } = useAppTranslation();

  const [view, setView] = useState<ConfigView | null>(null);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);

  const applyView = useCallback((next: ConfigView) => {
    setView(next);
    setInput(next.dataDirConfigured ?? next.dataDir);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const next = await getConfig();
      setLoadFailed(false);
      applyView(next);
    } catch (error: unknown) {
      console.error("Failed to load the data directory settings:", error);
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, [applyView]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async (target: string | null) => {
    setBusy(true);
    try {
      applyView(await setDataDir(target));
      toast.success(t("data.saved"));
    } catch (error: unknown) {
      console.error("Failed to set the data directory:", error);
      toast.error(t("data.saveFailed"));
    } finally {
      setBusy(false);
    }
  };

  const pick = async () => {
    const chosen = await open({ directory: true, defaultPath: input || view?.dataDir });
    if (typeof chosen === "string") setInput(chosen);
  };

  // The run mode is part of `config.json`, not the data-directory pointer, so it
  // saves through the regular config document and tells the other windows to
  // redraw the sidebar right away.
  const setNetworked = async (networked: boolean) => {
    if (!view || view.config.networked === networked) return;
    setBusy(true);
    try {
      setView(await saveConfig({ ...view.config, networked }));
      await emit(CONFIG_CHANGED_EVENT);
      toast.success(t("data.modeSaved"));
    } catch (error: unknown) {
      console.error("Failed to save the run mode:", error);
      toast.error(t("data.modeSaveFailed"));
    } finally {
      setBusy(false);
    }
  };

  if (!view) {
    return (
      <div className="space-y-4">
        <div>
          <h2 className="mb-1 text-lg font-semibold">{t("data.title")}</h2>
          <p className="text-muted-foreground text-sm">{t("data.description")}</p>
        </div>
        {loadFailed ? (
          <div
            role="alert"
            className="border-border flex flex-wrap items-center gap-3 rounded-lg border px-3 py-2 text-sm"
          >
            <TriangleAlert aria-hidden="true" className="size-4 shrink-0" />
            <span className="min-w-0 flex-1">{t("data.loadFailed")}</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={loading}
              onClick={() => void load()}
            >
              <RefreshCw aria-hidden="true" className="size-4" />
              {t("settings.retry")}
            </Button>
          </div>
        ) : (
          <Skeleton className="h-48 rounded-xl" />
        )}
      </div>
    );
  }

  // What a restart would use: the configured directory, or the default when the
  // pointer is cleared. Comparing it against the running one covers both moving
  // to a new directory and clearing back to the default.
  const target = view.dataDirConfigured ?? view.dataDirDefault;
  const pending = target !== view.dataDir;

  return (
    <div className="space-y-4">
      <div>
        <h2 className="mb-1 text-lg font-semibold">{t("data.title")}</h2>
        <p className="text-muted-foreground text-sm">{t("data.description")}</p>
      </div>

      {pending && (
        <div className="border-primary/40 bg-primary/5 flex items-center justify-between gap-3 rounded-lg border p-3">
          <div className="min-w-0">
            <p className="text-sm font-medium">{t("data.pendingTitle")}</p>
            <p className="text-muted-foreground mt-0.5 truncate font-mono text-xs" title={target}>
              {target}
            </p>
          </div>
          <Button size="sm" className="shrink-0" onClick={() => void relaunch()}>
            <RotateCcw className="size-4" />
            {t("data.restartNow")}
          </Button>
        </div>
      )}

      <div className="border-border flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3">
        <div className="min-w-0 flex-1 basis-52">
          <p id="data-mode-label" className="text-sm font-medium">
            {t("data.modeLabel")}
          </p>
          <p className="text-muted-foreground mt-0.5 text-xs">{t("data.modeHint")}</p>
        </div>
        <div
          role="group"
          aria-labelledby="data-mode-label"
          className="ms-auto flex flex-wrap items-center gap-1"
        >
          <Button
            type="button"
            size="sm"
            variant={view.config.networked ? "outline" : "default"}
            aria-pressed={!view.config.networked}
            disabled={busy}
            className="focus-visible:outline-foreground focus-visible:outline-2 focus-visible:outline-offset-2"
            onClick={() => void setNetworked(false)}
          >
            {!view.config.networked && <Check aria-hidden="true" className="size-3.5" />}
            {t("data.modeStandalone")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant={view.config.networked ? "default" : "outline"}
            aria-pressed={view.config.networked}
            disabled={busy}
            className="focus-visible:outline-foreground focus-visible:outline-2 focus-visible:outline-offset-2"
            onClick={() => void setNetworked(true)}
          >
            {view.config.networked && <Check aria-hidden="true" className="size-3.5" />}
            {t("data.modeNetworked")}
          </Button>
        </div>
      </div>

      <div className="border-border flex items-center justify-between gap-3 rounded-xl border px-4 py-3">
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 text-sm font-medium">
            <ShieldCheck className="size-4 shrink-0" />
            {t("data.vaultLabel")}
          </p>
          <p className="text-muted-foreground mt-0.5 text-xs">{t("data.vaultHint")}</p>
        </div>
        <Button
          size="sm"
          variant="outline"
          className="shrink-0"
          onClick={() => void openVaultWindow()}
        >
          {t("data.openVault")}
        </Button>
      </div>

      <div className="border-border flex items-center justify-between gap-3 rounded-xl border px-4 py-3">
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 text-sm font-medium">
            <Archive className="size-4 shrink-0" />
            {t("data.backupLabel")}
          </p>
          <p className="text-muted-foreground mt-0.5 text-xs">{t("data.backupHint")}</p>
        </div>
        <Button
          size="sm"
          variant="outline"
          className="shrink-0"
          onClick={() => void openBackupWindow()}
        >
          {t("data.openBackup")}
        </Button>
      </div>

      <div className="space-y-2">
        <label htmlFor="data-dir" className="text-sm font-medium">
          {t("data.dirLabel")}
        </label>
        <p className="text-muted-foreground text-xs">{t("data.dirHint")}</p>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            id="data-dir"
            value={input}
            onChange={(event) => setInput(event.target.value)}
            placeholder={view.dataDirDefault}
            spellCheck={false}
            className="min-w-0 flex-1 basis-48 font-mono text-xs"
          />
          <Button variant="outline" className="shrink-0" onClick={() => void pick()}>
            <FolderOpen aria-hidden="true" className="size-4" />
            {t("data.pick")}
          </Button>
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" disabled={busy} onClick={() => void save(input.trim() || null)}>
            {t("data.save")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={busy || view.dataDirConfigured === null}
            onClick={() => void save(null)}
          >
            {t("data.clear")}
          </Button>
        </div>
      </div>

      <div className="border-border space-y-2 border-t pt-4 text-xs">
        <Row label={t("data.currentLabel")} value={view.dataDir} muted={false} />
        <div className="text-muted-foreground flex items-center gap-1.5">
          <Database className="size-3.5 shrink-0" />
          <span>{t("data.currentHint")}</span>
        </div>
        <Row label={t("data.defaultLabel")} value={view.dataDirDefault} muted />
        <Row label={t("data.pointerLabel")} value={view.dataDirPointer} muted />
        <p className="text-muted-foreground">{t("data.pointerNote")}</p>
      </div>
    </div>
  );
}

/** One read-only "label: path" line, with the full value in the tooltip. */
function Row({ label, value, muted }: { label: string; value: string; muted: boolean }) {
  return (
    <div className="flex items-start gap-2">
      <span className="text-muted-foreground w-24 shrink-0">{label}</span>
      <ArrowRight className="text-muted-foreground mt-0.5 size-3 shrink-0" />
      <span className={cn("font-mono break-all", muted && "text-muted-foreground")} title={value}>
        {value}
      </span>
    </div>
  );
}
