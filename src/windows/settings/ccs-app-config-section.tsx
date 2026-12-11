import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { TFunction } from "i18next";
import { FolderOpen, Loader2, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import {
  ccsBrowseDirectory,
  ccsGetCcSwitchDb,
  ccsGetClaudeSwitches,
  ccsGetCodexSwitches,
  ccsGetResolvedDirs,
  ccsGetSettings,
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

/// 一行开关：名称 + 可选「?」说明 + 右侧开关。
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
        {description && <p className="text-muted-foreground mt-0.5 text-xs">{description}</p>}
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

/// 版本文案与配色：已安装显示 vX.Y.Z；无 CLI 的应用统一显示「—」；
/// 装了但取不到版本 / 未安装各给一句。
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

  // 版本检测单独走缓存：一次「打开设置」只检测一次，切分块回来不再重来。
  // 详情见 ./ccs-version-cache。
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

  /// 应用是否在「供应商」页签展示（未显式设置时用后端默认值：全部可见）。
  const isVisible = (app: AppId): boolean => visibleApps[app] ?? true;

  const handleToggleVisible = async (app: AppId, next: boolean) => {
    setTogglingApp(app);
    // 乐观更新。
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
    // 乐观更新。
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
      // 会话目录占用可能随开关变化，重新拉一次。
      await refresh();
    } catch (error) {
      toast.error(String(error));
      await refresh();
    } finally {
      setCompressionBusy(false);
    }
  };

  const handleToggleSyncCcSwitch = async (next: boolean) => {
    // 乐观更新。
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
    // 乐观更新。
    setSettings((prev) => (prev ? { ...prev, syncFromCcSwitch: next } : prev));
    try {
      await ccsSetSyncFromCcSwitch(next);
      toast.success(t("cc-switch.settings.saved", "Saved"));
    } catch (error) {
      toast.error(String(error));
      await refresh();
    }
  };

  /// Qoder / WorkBuddy 的版本（国际版 / 国内版）写回整份设置。
  const handleEditionChange = async (app: AppId, edition: "global" | "cn") => {
    if (!settings) return;
    const next: CcsSettings =
      app === "qoder"
        ? { ...settings, qoderEdition: edition }
        : { ...settings, workbuddyEdition: edition };
    setBusyApp(app);
    // 乐观更新：失败时 refresh 拉回服务端状态。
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

  /// 版本选择行（仅 Qoder / WorkBuddy）。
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
      <div className="flex items-center gap-3 py-2.5">
        <span className="w-28 shrink-0 text-sm">{t("cc-switch.settings.edition")}</span>
        <Select
          value={value}
          onValueChange={(next) => void handleEditionChange(app, next as "global" | "cn")}
          disabled={loading || busyApp === app}
        >
          <SelectTrigger size="sm" className="w-44" aria-label={t("cc-switch.settings.edition")}>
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
        <span className="text-muted-foreground min-w-0 flex-1 truncate text-xs">{hint}</span>
      </div>
    );
  };

  /// 目录行：路径只读展示 + 覆盖时显示重置 + 浏览。
  const directoryRow = (app: AppId) => {
    const overridden = !!overrides[app];
    return (
      <div className="flex items-center gap-3 py-2.5">
        <span className="w-28 shrink-0 text-sm">{t("cc-switch.settings.configDir")}</span>
        <span className="text-muted-foreground min-w-0 flex-1 truncate font-mono text-xs">
          {resolved[app] ?? "—"}
        </span>
        {overridden && (
          <Button
            size="sm"
            variant="ghost"
            className="h-8 px-2 text-xs"
            disabled={busyApp === app}
            onClick={() => handleReset(app)}
          >
            <RotateCcw className="size-3.5" />
            {t("cc-switch.settings.reset")}
          </Button>
        )}
        <Button
          size="sm"
          variant="outline"
          className="h-8 px-2 text-xs"
          disabled={busyApp === app}
          onClick={() => handleBrowse(app)}
        >
          <FolderOpen className="size-3.5" />
          {t("cc-switch.settings.browse")}
        </Button>
      </div>
    );
  };

  /// 应用分块：图标 + 名称 + 版本 + 显示开关，卡片内放该应用专属开关与配置目录。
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
        label="应用到 Claude Code 插件"
        help={{
          title: "应用到 Claude Code 插件",
          body: "开启后 VS Code Claude Code 插件的供应商将随本软件切换。原理是在 Claude 配置目录的 config.json 写入 primaryApiKey。",
        }}
        checked={!!claudeSwitches.enableClaudePluginIntegration}
        disabled={loading}
        onCheckedChange={(v) => toggleClaudeSwitch("enableClaudePluginIntegration", v)}
      />
      <SwitchRow
        label="跳过 Claude Code 初次安装确认"
        help={{
          title: "跳过 Claude Code 初次安装确认",
          body: "Claude Code 第一次启动时会先走一遍引导流程，要求选主题并登录 Anthropic 账号。如果你用的是第三方供应商，不需要登录官方账号，开启后就能跳过这一步直接使用。原理是在 ~/.claude.json 里写入 hasCompletedOnboarding: true；关闭时删除该字段，下次启动会重新出现引导。",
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
        label="非接管切换时保留官方登录"
        help={{
          title: "非接管切换时保留官方登录",
          body: "切换第三方供应商时不覆盖 Codex 官方登录（~/.codex/auth.json 只保留 ChatGPT 登录，第三方 Key 写进 config.toml 的路由表）。本软件始终如此，无需配置。",
        }}
        description="始终开启：第三方 Key 不写入 auth.json，官方登录不被覆盖"
        checked
        disabled
      />
      <SwitchRow
        label="压缩 Codex 历史会话"
        help={{
          title: "压缩 Codex 历史会话",
          body: "打开后 Codex 每次启动时会在后台把 7 天以上没动过的会话文件压缩保存，明显减少占用的磁盘空间；在这些会话上继续对话时 Codex 会自动解压。这是 Codex 还在开发中的功能，需要较新版本的 Codex，重启 Codex 后生效。关闭后不再压缩，已压缩的会话保持原样。原理是写入 config.toml 的 [features] local_thread_store_compression。",
        }}
        description={
          codexSwitches ? `会话目录当前占用 ${formatBytes(codexSwitches.sessionsBytes)}` : undefined
        }
        checked={!!codexSwitches?.sessionCompression}
        disabled={loading || compressionBusy}
        onCheckedChange={(v) => void toggleSessionCompression(v)}
      />
    </>
  );

  const databaseStatus = ccswitchDb
    ? ccswitchDb.exists
      ? `已检测到 ${ccswitchDb.path}`
      : `未检测到 ${ccswitchDb.path}，请先安装 CC Switch`
    : undefined;

  return (
    <div className="space-y-5">
      <div>
        <h2 className="mb-1 text-lg font-semibold">{t("cc-switch.settings.title")}</h2>
        <p className="text-muted-foreground text-sm">{t("cc-switch.settings.subtitle")}</p>
      </div>

      <div className="divide-border divide-y rounded-lg border px-3">
        <SwitchRow
          label="切换时同步到 CC Switch"
          help={{
            title: "切换时同步到 CC Switch",
            body: "开启后，切换供应商时会顺带把官方 CC Switch 数据库（~/.cc-switch/cc-switch.db）里该应用的「当前供应商」标记改成同一条，两个工具显示的选择保持一致。只有当官方库里存在相同 ID 的供应商时才会写入。",
          }}
          description={databaseStatus}
          checked={syncCcSwitchDb}
          disabled={loading || !ccswitchDb?.exists}
          onCheckedChange={(v) => void handleToggleSyncCcSwitch(v)}
        />
        <SwitchRow
          label="进入页面时采用 CC Switch 的选择"
          help={{
            title: "进入页面时采用 CC Switch 的选择",
            body: "开启后，打开「CC Switch - 供应商」页面或切换应用页签时，如果官方 CC Switch 数据库里的当前供应商与本软件不同、且本软件也有相同 ID 的供应商，就会自动切换过去，并把它的配置写入 CLI 配置文件。这样在 CC Switch 里换了供应商，回到本软件就能直接跟上；以 CC Switch 为准，会覆盖本软件的当前供应商。",
          }}
          description={
            ccswitchDb?.exists
              ? "以 CC Switch 的当前选择为准，覆盖本软件的当前供应商"
              : databaseStatus
          }
          checked={syncFromCcSwitch}
          disabled={loading || !ccswitchDb?.exists}
          onCheckedChange={(v) => void handleToggleSyncFromCcSwitch(v)}
        />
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
