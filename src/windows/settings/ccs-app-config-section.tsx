import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { TFunction } from "i18next";
import { Download, FolderOpen, Loader2, RotateCcw, Upload } from "lucide-react";
import { toast } from "sonner";
import {
  ccsBrowseDirectory,
  ccsExportToCcSwitch,
  ccsGetCcSwitchDb,
  ccsGetClaudeSwitches,
  ccsGetCodexSwitches,
  ccsGetResolvedDirs,
  ccsGetSettings,
  ccsImportFromCcSwitch,
  ccsSaveSettings,
  ccsSetAppVisible,
  ccsSetCodexSessionCompression,
  ccsSetConfigDir,
  ccsSetPluginIntegration,
  ccsSetSkipOnboarding,
  ccsSetSyncCcSwitchDb,
  ccsSetSyncFromCcSwitch,
} from "@/commands";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { HelpTip } from "@/components/ui/help-tip";
import { AppGlyph } from "@/components/icons/app-glyph";
import { ALL_APP_IDS, APP_DISPLAY } from "@/pages/cc-switch/app-meta";
import { useAppTranslation } from "@/hooks/use-app-translation";
import type {
  AppId,
  CcsCodexSwitches,
  CcsSettings,
  CcsSwitchDb,
  ToolVersion,
} from "@/commands/services/ccs/types";
import { cn } from "@/lib/utils";
import { loadToolVersions } from "./ccs-version-cache";

/// One switch row: label, optional help tooltip and the switch on the right.
function SwitchRow({
  label,
  help,
  description,
  checked,
  disabled,
  onCheckedChange,
}: {
  label: string;
  help: { title: string; body: ReactNode };
  description?: ReactNode;
  checked: boolean;
  disabled?: boolean;
  onCheckedChange?: (value: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4 py-2.5">
      <div className="min-w-0">
        <div className="flex items-center gap-1">
          <span className="text-sm font-medium">{label}</span>
          <HelpTip title={help.title}>{help.body}</HelpTip>
        </div>
        {description && (
          <p className="text-muted-foreground mt-0.5 text-xs break-words">{description}</p>
        )}
      </div>
      <Switch
        checked={checked}
        disabled={disabled}
        onCheckedChange={onCheckedChange}
        aria-label={label}
      />
    </div>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(1)} ${units[unit]}`;
}

/// Version label and colour: installed shows vX.Y.Z; apps without a CLI show
/// "—"; a broken install and a missing CLI each get their own text.
function versionLabel(
  v: ToolVersion | undefined,
  t: TFunction
): { text: string; className: string } | null {
  if (!v) return null;
  if (v.envType === "none") return { text: "—", className: "text-muted-foreground" };
  if (v.version != null) {
    return { text: `v${v.version}`, className: "text-emerald-600 dark:text-emerald-400" };
  }
  if (v.installedButBroken) {
    return {
      text: t("cc-switch.settings.versionUnavailable", "Version unavailable"),
      className: "text-warning",
    };
  }
  return {
    text: t("cc-switch.settings.versionMissing", "Not installed"),
    className: "text-muted-foreground",
  };
}

export function CcsAppConfigSection() {
  const { t } = useAppTranslation();
  const [claudeSwitches, setClaudeSwitches] = useState<Record<string, boolean>>({});
  const [codexSwitches, setCodexSwitches] = useState<CcsCodexSwitches | null>(null);
  const [resolved, setResolved] = useState<Record<string, string>>({});
  const [settings, setSettings] = useState<CcsSettings | null>(null);
  const [ccswitchDb, setCcswitchDb] = useState<CcsSwitchDb | null>(null);
  const [transfer, setTransfer] = useState<"import" | "export" | null>(null);
  const [versions, setVersions] = useState<Record<string, ToolVersion>>({});
  const [versionsLoading, setVersionsLoading] = useState(true);
  const [loading, setLoading] = useState(true);
  const [busyApp, setBusyApp] = useState<string | null>(null);
  const [togglingApp, setTogglingApp] = useState<string | null>(null);
  const [compressionBusy, setCompressionBusy] = useState(false);

  const overrides = settings?.configDirs ?? {};
  const visibleApps = settings?.visibleApps ?? {};
  const syncCcSwitchDb = !!settings?.syncCcSwitchDb;
  const syncFromCcSwitch = !!settings?.syncFromCcSwitch;

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [claude, codex, dirs, nextSettings, ccswitch] = await Promise.all([
        ccsGetClaudeSwitches(),
        ccsGetCodexSwitches(),
        ccsGetResolvedDirs(),
        ccsGetSettings(),
        ccsGetCcSwitchDb(),
      ]);
      setClaudeSwitches(claude);
      setCodexSwitches(codex);
      setResolved(dirs);
      setSettings(nextSettings);
      setCcswitchDb(ccswitch);
    } catch (error) {
      toast.error(String(error));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Version detection has its own cache: opening Settings checks once, and
  // coming back to this section does not start over. See ./ccs-version-cache.
  useEffect(() => {
    let alive = true;
    void loadToolVersions()
      .then((toolVersions) => {
        if (!alive) return;
        const map: Record<string, ToolVersion> = {};
        for (const v of toolVersions) map[v.name] = v;
        setVersions(map);
      })
      .catch((error) => {
        if (alive) toast.error(String(error));
      })
      .finally(() => {
        if (alive) setVersionsLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const handleBrowse = async (app: AppId) => {
    setBusyApp(app);
    try {
      const picked = await ccsBrowseDirectory(app);
      if (picked) {
        await ccsSetConfigDir(app, picked);
        toast.success(t("cc-switch.settings.configDirUpdated", "Config directory updated"));
        await refresh();
      }
    } catch (error) {
      toast.error(String(error));
    } finally {
      setBusyApp(null);
    }
  };

  const handleReset = async (app: AppId) => {
    setBusyApp(app);
    try {
      await ccsSetConfigDir(app, null);
      toast.success(t("cc-switch.settings.configDirReset", "Reset to the default directory"));
      await refresh();
    } catch (error) {
      toast.error(String(error));
    } finally {
      setBusyApp(null);
    }
  };

  /// Whether the app appears on the Providers page (the backend default when
  /// unset: visible).
  const isVisible = (app: AppId): boolean => visibleApps[app] ?? true;

  const handleToggleVisible = async (app: AppId, next: boolean) => {
    setTogglingApp(app);
    // Optimistic update.
    setSettings((prev) =>
      prev ? { ...prev, visibleApps: { ...prev.visibleApps, [app]: next } } : prev
    );
    try {
      await ccsSetAppVisible(app, next);
      const s = await ccsGetSettings();
      setSettings(s);
      toast.success(
        next
          ? t("cc-switch.settings.enabled", "Enabled")
          : t("cc-switch.settings.disabled", "Disabled")
      );
    } catch (error) {
      toast.error(String(error));
      await refresh();
    } finally {
      setTogglingApp(null);
    }
  };

  const toggleClaudeSwitch = async (key: string, next: boolean) => {
    // Optimistic update.
    setClaudeSwitches((prev) => ({ ...prev, [key]: next }));
    try {
      if (key === "skipClaudeOnboarding") {
        await ccsSetSkipOnboarding(next);
      } else if (key === "enableClaudePluginIntegration") {
        await ccsSetPluginIntegration(next);
      }
      toast.success(t("cc-switch.settings.saved", "Saved"));
    } catch (error) {
      toast.error(String(error));
      await refresh();
    }
  };

  const toggleSessionCompression = async (next: boolean) => {
    setCompressionBusy(true);
    setCodexSwitches((prev) => (prev ? { ...prev, sessionCompression: next } : prev));
    try {
      const applied = await ccsSetCodexSessionCompression(next);
      setCodexSwitches((prev) => (prev ? { ...prev, sessionCompression: applied } : prev));
      toast.success(t("cc-switch.settings.saved", "Saved"));
      // The session-directory size may change with the switch; reload it.
      await refresh();
    } catch (error) {
      toast.error(String(error));
      await refresh();
    } finally {
      setCompressionBusy(false);
    }
  };

  const transferDisabled = loading || transfer !== null || !ccswitchDb?.exists;
  const handleTransfer = async (direction: "import" | "export") => {
    if (transferDisabled) return;
    setTransfer(direction);
    const importing = direction === "import";
    try {
      const result = importing ? await ccsImportFromCcSwitch() : await ccsExportToCcSwitch();
      if (result.added || result.updated) {
        toast.success(
          t(
            importing ? "cc-switch.settings.importSuccess" : "cc-switch.settings.exportSuccess",
            result
          )
        );
      } else {
        toast.info(
          t(importing ? "cc-switch.settings.importUnchanged" : "cc-switch.settings.exportUnchanged")
        );
      }
    } catch (error) {
      toast.error(
        t(importing ? "cc-switch.settings.importFailed" : "cc-switch.settings.exportFailed"),
        {
          description: String(error),
        }
      );
      await refresh();
    } finally {
      setTransfer(null);
    }
  };

  const handleToggleSyncCcSwitch = async (next: boolean) => {
    // Optimistic update.
    setSettings((prev) => (prev ? { ...prev, syncCcSwitchDb: next } : prev));
    try {
      await ccsSetSyncCcSwitchDb(next);
      toast.success(t("cc-switch.settings.saved", "Saved"));
    } catch (error) {
      toast.error(String(error));
      await refresh();
    }
  };

  const handleToggleSyncFromCcSwitch = async (next: boolean) => {
    // Optimistic update.
    setSettings((prev) => (prev ? { ...prev, syncFromCcSwitch: next } : prev));
    try {
      await ccsSetSyncFromCcSwitch(next);
      toast.success(t("cc-switch.settings.saved", "Saved"));
    } catch (error) {
      toast.error(String(error));
      await refresh();
    }
  };

  /// The Qoder / WorkBuddy edition (international / China) is written back as
  /// the whole settings object.
  const handleEditionChange = async (app: AppId, edition: "global" | "cn") => {
    if (!settings) return;
    const next: CcsSettings =
      app === "qoder"
        ? { ...settings, qoderEdition: edition }
        : { ...settings, workbuddyEdition: edition };
    setBusyApp(app);
    // Optimistic update: refresh pulls the server state back on failure.
    setSettings(next);
    try {
      await ccsSaveSettings(next);
      toast.success(t("cc-switch.settings.saved", "Saved"));
    } catch (error) {
      toast.error(String(error));
      await refresh();
    } finally {
      setBusyApp(null);
    }
  };

  /// Edition row (Qoder / WorkBuddy only).
  const editionRow = (app: AppId) => {
    if (app !== "qoder" && app !== "workbuddy") return null;
    const value =
      app === "qoder"
        ? (settings?.qoderEdition ?? "global")
        : (settings?.workbuddyEdition ?? "global");
    const hint =
      app === "qoder"
        ? t(
            "cc-switch.settings.qoderEditionHint",
            "Global uses ~/.qoder; mainland China uses ~/.qoder-cn."
          )
        : t(
            "cc-switch.settings.workbuddyEditionHint",
            "Select the WorkBuddy edition installed on this machine."
          );
    return (
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2 py-2.5">
        <span className="w-28 shrink-0 pt-1.5 text-sm">{t("cc-switch.settings.edition")}</span>
        <div className="min-w-0 flex-1 basis-52 space-y-1">
          <Select
            value={value}
            onValueChange={(next) => void handleEditionChange(app, next as "global" | "cn")}
            disabled={loading || busyApp === app}
          >
            <SelectTrigger
              size="sm"
              className="w-44 max-w-full"
              aria-label={t("cc-switch.settings.edition")}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="global">
                {t("cc-switch.settings.editionGlobal", "Global")}
              </SelectItem>
              <SelectItem value="cn">
                {t("cc-switch.settings.editionCn", "China (Mainland)")}
              </SelectItem>
            </SelectContent>
          </Select>
          <p className="text-muted-foreground text-xs break-words">{hint}</p>
        </div>
      </div>
    );
  };

  /// Directory row: read-only path, reset when overridden, and browse.
  const directoryRow = (app: AppId) => {
    const overridden = !!overrides[app];
    return (
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2 py-2.5">
        <span className="w-28 shrink-0 text-sm sm:pt-1.5">{t("cc-switch.settings.configDir")}</span>
        <span className="text-muted-foreground min-w-0 flex-1 basis-48 font-mono text-xs break-all sm:pt-1.5">
          {resolved[app] ?? "—"}
        </span>
        <div className="ms-auto flex shrink-0 items-center gap-1">
          {overridden && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="px-2 text-xs"
              disabled={busyApp === app}
              onClick={() => handleReset(app)}
            >
              <RotateCcw aria-hidden="true" className="size-3.5" />
              {t("cc-switch.settings.reset")}
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="px-2 text-xs"
            disabled={busyApp === app}
            onClick={() => handleBrowse(app)}
          >
            <FolderOpen aria-hidden="true" className="size-3.5" />
            {t("cc-switch.settings.browse")}
          </Button>
        </div>
      </div>
    );
  };

  /// App block: icon, name, version and visibility switch; the card holds the
  /// app-specific switches and the config directory.
  const appBlock = (app: AppId, switches?: ReactNode) => {
    const display = APP_DISPLAY[app];
    const version = versionLabel(versions[app], t);
    return (
      <div key={app} className="space-y-2">
        <div className="flex items-center gap-2">
          <span className={cn("flex size-6 items-center justify-center rounded-md", display.color)}>
            <AppGlyph app={app} className="size-3.5" />
          </span>
          <h3 className="text-sm font-medium">{display.name}</h3>
          {versionsLoading ? (
            <Loader2
              className="text-muted-foreground size-3 animate-spin"
              aria-label={t("cc-switch.settings.detectingVersions", "Detecting versions")}
            />
          ) : (
            version && (
              <span className={cn("font-mono text-xs", version.className)}>{version.text}</span>
            )
          )}
          <Switch
            className="ml-auto"
            checked={isVisible(app)}
            disabled={loading || togglingApp === app}
            onCheckedChange={(checked) => void handleToggleVisible(app, checked)}
            aria-label={`${display.name} · ${t("cc-switch.settings.visible")}`}
          />
        </div>
        <div className="divide-border divide-y rounded-lg border px-3">
          {editionRow(app)}
          {switches}
          {directoryRow(app)}
        </div>
      </div>
    );
  };

  const claudeSwitchesNode = (
    <>
      <SwitchRow
        label={t("cc-switch.settings.claudePlugin")}
        help={{
          title: t("cc-switch.settings.claudePlugin"),
          body: t("cc-switch.settings.claudePluginHelp"),
        }}
        checked={!!claudeSwitches.enableClaudePluginIntegration}
        disabled={loading}
        onCheckedChange={(v) => toggleClaudeSwitch("enableClaudePluginIntegration", v)}
      />
      <SwitchRow
        label={t("cc-switch.settings.skipOnboarding")}
        help={{
          title: t("cc-switch.settings.skipOnboarding"),
          body: t("cc-switch.settings.skipOnboardingHelp"),
        }}
        checked={!!claudeSwitches.skipClaudeOnboarding}
        disabled={loading}
        onCheckedChange={(v) => toggleClaudeSwitch("skipClaudeOnboarding", v)}
      />
    </>
  );

  const codexSwitchesNode = (
    <>
      <SwitchRow
        label={t("cc-switch.settings.codexPreserveLogin")}
        help={{
          title: t("cc-switch.settings.codexPreserveLogin"),
          body: t("cc-switch.settings.codexPreserveLoginHelp"),
        }}
        description={t("cc-switch.settings.codexPreserveLoginDescription")}
        checked
        disabled
      />
      <SwitchRow
        label={t("cc-switch.settings.codexCompression")}
        help={{
          title: t("cc-switch.settings.codexCompression"),
          body: t("cc-switch.settings.codexCompressionHelp"),
        }}
        description={
          codexSwitches
            ? t("cc-switch.settings.codexCompressionDescription", {
                size: formatBytes(codexSwitches.sessionsBytes),
              })
            : undefined
        }
        checked={!!codexSwitches?.sessionCompression}
        disabled={loading || compressionBusy}
        onCheckedChange={(v) => void toggleSessionCompression(v)}
      />
    </>
  );

  const databaseStatus = ccswitchDb ? (
    <span className="block space-y-0.5">
      <span className="block">
        {t(ccswitchDb.exists ? "cc-switch.settings.dbDetected" : "cc-switch.settings.dbMissing")}
      </span>
      <span className="block font-mono break-all">{ccswitchDb.path}</span>
    </span>
  ) : undefined;

  return (
    <div className="space-y-5">
      <div>
        <h2 className="mb-1 text-lg font-semibold">{t("cc-switch.settings.title")}</h2>
        <p className="text-muted-foreground text-sm">{t("cc-switch.settings.subtitle")}</p>
      </div>

      <div className="divide-border divide-y rounded-lg border px-3">
        <SwitchRow
          label={t("cc-switch.settings.syncCcSwitch")}
          help={{
            title: t("cc-switch.settings.syncCcSwitch"),
            body: t("cc-switch.settings.syncCcSwitchHelp"),
          }}
          description={databaseStatus}
          checked={syncCcSwitchDb}
          disabled={loading || !ccswitchDb?.exists}
          onCheckedChange={(v) => void handleToggleSyncCcSwitch(v)}
        />
        <SwitchRow
          label={t("cc-switch.settings.syncFromCcSwitch")}
          help={{
            title: t("cc-switch.settings.syncFromCcSwitch"),
            body: t("cc-switch.settings.syncFromCcSwitchHelp"),
          }}
          description={
            ccswitchDb?.exists
              ? t("cc-switch.settings.syncFromCcSwitchDescription")
              : databaseStatus
          }
          checked={syncFromCcSwitch}
          disabled={loading || !ccswitchDb?.exists}
          onCheckedChange={(v) => void handleToggleSyncFromCcSwitch(v)}
        />
        {(["import", "export"] as const).map((direction) => {
          const Icon = direction === "import" ? Download : Upload;
          const busy = transfer === direction;
          const id = `ccs-${direction}`;
          return (
            <div
              key={direction}
              className="grid gap-2 py-2.5 sm:grid-cols-[minmax(0,1fr)_10rem] sm:items-center sm:gap-4"
            >
              <div className="min-w-0">
                <span id={`${id}-title`} className="text-sm font-medium">
                  {t(`cc-switch.settings.${direction}Title`)}
                </span>
                <p
                  id={`${id}-description`}
                  className="text-muted-foreground mt-0.5 text-xs break-words"
                >
                  {t(`cc-switch.settings.${direction}Description`)}
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="w-fit sm:w-full"
                aria-describedby={`${id}-title ${id}-description`}
                aria-busy={busy}
                disabled={transferDisabled}
                onClick={() => void handleTransfer(direction)}
              >
                {busy ? (
                  <Loader2 data-icon="inline-start" className="animate-spin" />
                ) : (
                  <Icon data-icon="inline-start" />
                )}
                {t(
                  busy
                    ? `cc-switch.settings.${direction}ing`
                    : `cc-switch.settings.${direction}Action`
                )}
              </Button>
            </div>
          );
        })}
      </div>

      <div className="space-y-4">
        {ALL_APP_IDS.map((app) =>
          appBlock(
            app,
            app === "claude" ? claudeSwitchesNode : app === "codex" ? codexSwitchesNode : undefined
          )
        )}
      </div>

      <p className="text-muted-foreground text-xs">
        {t(
          "cc-switch.settings.atLeastOneHint",
          "Keep at least one app enabled; otherwise the Providers page has nothing to switch."
        )}
      </p>
    </div>
  );
}
