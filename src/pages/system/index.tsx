import { useCallback, useEffect, useState } from "react";
import { relaunch } from "@tauri-apps/plugin-process";
import { FolderOpen, RefreshCw, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/app-shell";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { devtoolsStatus, getConfig, openPath, saveConfig } from "@/commands";
import type { LogLevel, SystemConfig } from "@/commands/services/config/types";
import { useAppTranslation } from "@/hooks/use-app-translation";

const LEVELS: LogLevel[] = ["off", "warn", "info", "debug"];

/** System settings: log verbosity and the WebView inspector entry points. */
export default function SystemPage() {
  const { t } = useAppTranslation();
  const [draft, setDraft] = useState<SystemConfig | null>(null);
  const [saved, setSaved] = useState<SystemConfig | null>(null);
  const [available, setAvailable] = useState(false);
  const [logDir, setLogDir] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [view, status] = await Promise.all([getConfig(), devtoolsStatus()]);
      setDraft({ ...view.config.system });
      setSaved({ ...view.config.system });
      setAvailable(status.available);
      setLogDir(`${view.dataDir}\\logs`);
    } catch (error) {
      console.error("Failed to load system settings:", error);
      toast.error(t("system.loadFailed"));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async (next: SystemConfig) => {
    setSaving(true);
    try {
      const view = await getConfig();
      await saveConfig({ ...view.config, system: next });
      setDraft(next);
      setSaved(next);
      toast.success(t("system.saved"));
    } catch (error) {
      console.error("Failed to save system settings:", error);
      toast.error(t("system.saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  const pending =
    draft !== null &&
    saved !== null &&
    (draft.logLevel !== saved.logLevel || draft.devTools !== saved.devTools);

  return (
    <AppShell>
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-6 p-6">
        <header>
          <h1 className="text-xl font-semibold">{t("system.title")}</h1>
          <p className="text-muted-foreground mt-1 text-sm">{t("system.description")}</p>
        </header>

        {pending && (
          <div className="border-warning/40 bg-warning/10 flex items-center justify-between gap-3 rounded-lg border p-3">
            <span className="flex items-center gap-2 text-sm">
              <TriangleAlert className="size-4 shrink-0" />
              {t("system.pendingTitle")}
            </span>
            <Button size="sm" onClick={() => void relaunch()}>
              <RefreshCw className="size-3.5" />
              {t("system.restartNow")}
            </Button>
          </div>
        )}

        <section className="rounded-lg border p-4">
          <h2 className="text-sm font-semibold">{t("system.logLevelLabel")}</h2>
          <p className="text-muted-foreground mt-1 text-xs">{t("system.logLevelHint")}</p>
          <div className="mt-3 max-w-xs">
            <Select
              disabled={loading || saving || !draft}
              value={draft?.logLevel ?? "warn"}
              onValueChange={(value) => {
                if (!draft) return;
                void save({ ...draft, logLevel: value as LogLevel });
              }}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {LEVELS.map((level) => (
                  <SelectItem key={level} value={level}>
                    {t(`system.level${level[0].toUpperCase()}${level.slice(1)}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </section>

        <section className="rounded-lg border p-4">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="text-sm font-semibold">{t("system.devToolsLabel")}</h2>
              <p className="text-muted-foreground mt-1 text-xs">
                {available ? t("system.devToolsHint") : t("system.devToolsUnavailable")}
              </p>
            </div>
            <Switch
              checked={Boolean(draft?.devTools)}
              disabled={loading || saving || !draft || !available}
              onCheckedChange={(checked) => {
                if (!draft) return;
                void save({ ...draft, devTools: checked });
              }}
            />
          </div>
        </section>

        <section className="rounded-lg border p-4">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="text-sm font-semibold">{t("system.openLogDir")}</h2>
              <p className="text-muted-foreground mt-1 text-xs">{t("system.logDirHint")}</p>
            </div>
            <Button
              variant="outline"
              size="sm"
              disabled={!logDir}
              onClick={() => void openPath(logDir)}
            >
              <FolderOpen className="size-3.5" />
              {t("system.openLogDir")}
            </Button>
          </div>
        </section>
      </div>
    </AppShell>
  );
}
