import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Boxes, Loader2, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import {
  mcphubGetSettings,
  mcphubRegenerateCache,
  mcphubUpdateSettings,
  type McpHubMode,
  type SettingsView,
} from "@/commands";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";
import { InlineError } from "./ui-bits";

const MODE_OPTIONS: Array<{ value: McpHubMode; descKey: string }> = [
  { value: "discover", descKey: "mcphub.settings.modeDiscoverDesc" },
  { value: "passthrough", descKey: "mcphub.settings.modePassthroughDesc" },
];

interface SettingsTabProps {
  activeMode?: McpHubMode;
  topModeBusy?: boolean;
  onWriteStateChange?: (writing: boolean) => void;
  onChanged?: () => void;
}

export function SettingsTab({
  activeMode,
  topModeBusy = false,
  onWriteStateChange,
  onChanged,
}: SettingsTabProps) {
  const { t } = useAppTranslation();
  const [settings, setSettings] = useState<SettingsView | null>(null);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [rebuilding, setRebuilding] = useState(false);
  const [mode, setMode] = useState<McpHubMode>("discover");
  const [modeTouched, setModeTouched] = useState(false);
  const [baseMode, setBaseMode] = useState<McpHubMode | null>(null);
  const [modeConflict, setModeConflict] = useState(false);
  const [idleTimeout, setIdleTimeout] = useState<number>(300);
  const [preload, setPreload] = useState<"all" | "none" | "selected">("all");
  const [selected, setSelected] = useState<string[]>([]);
  const savingRef = useRef(false);
  const rebuildingRef = useRef(false);
  const lastActiveModeRef = useRef<McpHubMode | undefined>(activeMode);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const s = await mcphubGetSettings();
      setSettings(s);
      setLoadError(false);
      setMode(s.mode);
      setBaseMode(s.mode);
      setModeTouched(false);
      setModeConflict(false);
      setIdleTimeout(s.idleTimeout);
      setPreload(Array.isArray(s.preload) ? "selected" : s.preload);
      setSelected(Array.isArray(s.preload) ? [...new Set(s.preload)] : []);
    } catch (error) {
      console.error("mcphub get settings:", error);
      setLoadError(true);
    } finally {
      setLoading(false);
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Keep an untouched draft in step with the summary's effective mode.
  useEffect(() => {
    if (activeMode === undefined) return;
    const previous = lastActiveModeRef.current;
    lastActiveModeRef.current = activeMode;
    if (previous === activeMode) return;
    if (!modeTouched) {
      setMode(activeMode);
      setBaseMode(activeMode);
      setModeConflict(false);
    } else if (activeMode === mode) {
      setBaseMode(activeMode);
      setModeConflict(false);
    } else if (activeMode !== baseMode) {
      setModeConflict(true);
    } else {
      setModeConflict(false);
    }
  }, [activeMode, baseMode, mode, modeTouched]);

  const handleReload = async () => {
    await load();
    onChanged?.();
  };

  const handleModeSelect = (value: McpHubMode) => {
    setMode(value);
    setModeTouched(true);
    if (modeConflict && activeMode !== undefined && value === activeMode) {
      setModeConflict(false);
      setBaseMode(activeMode);
    }
  };

  const handleSave = async () => {
    if (savingRef.current || topModeBusy || modeConflict || !settings || loadError || loading) {
      return;
    }
    savingRef.current = true;
    setSaving(true);
    onWriteStateChange?.(true);
    try {
      const clamped = Math.min(3600, Math.max(30, Math.round(Number(idleTimeout)) || 300));
      await mcphubUpdateSettings({
        mode,
        idleTimeout: clamped,
        preload: preload === "selected" ? selected : preload,
      });
      toast.success(t("mcphub.settings.saved"));
      onChanged?.();
      await load();
    } catch (error) {
      console.error("mcphub update settings:", error);
      toast.error(t("mcphub.settings.saveFailed"));
    } finally {
      savingRef.current = false;
      setSaving(false);
      onWriteStateChange?.(false);
    }
  };

  const handleRebuild = async () => {
    if (rebuildingRef.current || loadError || !settings || loading) return;
    rebuildingRef.current = true;
    setRebuilding(true);
    try {
      await mcphubRegenerateCache();
      toast.success(t("mcphub.regenerated"));
      await load();
    } catch (error) {
      console.error("mcphub regenerate:", error);
      toast.error(t("mcphub.regenerateFailed"));
    } finally {
      rebuildingRef.current = false;
      setRebuilding(false);
    }
  };

  if (!loaded && loading) {
    return (
      <div className="flex h-32 items-center justify-center gap-2 text-sm">
        <Loader2 className="size-4 animate-spin" />
        {t("mcphub.loading")}
      </div>
    );
  }

  if (settings === null) {
    return (
      <InlineError
        message={t("mcphub.settings.loadFailed")}
        onRetry={() => void load()}
        retrying={loading}
      />
    );
  }

  const busy = saving || topModeBusy || loading;

  return (
    <div className="flex flex-col gap-5">
      {loadError && (
        <InlineError
          message={t("mcphub.settings.loadFailed")}
          detail={t("mcphub.staleHint")}
          onRetry={() => void load()}
          retrying={loading}
        />
      )}

      {modeConflict && (
        <div
          role="alert"
          className="border-border bg-muted/40 text-foreground flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-sm"
        >
          <AlertTriangle className="size-4 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1 break-words">{t("mcphub.settings.modeConflict")}</span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void handleReload()}
            disabled={loading}
          >
            {t("mcphub.settings.reload")}
          </Button>
        </div>
      )}

      {/* Mode */}
      <div className="flex flex-col gap-2">
        <span id="mcphub-mode-label" className="text-sm font-medium">
          {t("mcphub.settings.mode")}
        </span>
        <div
          role="radiogroup"
          aria-labelledby="mcphub-mode-label"
          className="grid grid-cols-1 gap-2 sm:grid-cols-2"
        >
          {MODE_OPTIONS.map((opt) => (
            <label
              key={opt.value}
              className={cn(
                "has-[:focus-visible]:outline-foreground rounded-lg border p-3 transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2",
                busy ? "cursor-not-allowed opacity-60" : "cursor-pointer",
                mode === opt.value ? "border-primary bg-primary/5" : "border-border hover:bg-accent"
              )}
            >
              <div className="flex items-center gap-2">
                <input
                  type="radio"
                  name="mcphub-mode"
                  value={opt.value}
                  checked={mode === opt.value}
                  disabled={busy}
                  onChange={() => handleModeSelect(opt.value)}
                />
                <span className="font-mono text-sm font-medium">{opt.value}</span>
              </div>
              <p className="text-muted-foreground mt-1.5 text-xs">{t(opt.descKey)}</p>
            </label>
          ))}
        </div>
      </div>

      <fieldset disabled={busy} className="flex flex-col gap-2 text-sm">
        <legend className="mb-2 font-medium">{t("mcphub.settings.preload")}</legend>
        <div className="flex flex-wrap gap-4">
          {(["all", "none", "selected"] as const).map((option) => (
            <label key={option} className="flex items-center gap-2">
              <input
                type="radio"
                name="mcphub-preload"
                value={option}
                checked={preload === option}
                onChange={() => setPreload(option)}
              />
              {t(`mcphub.settings.preloadOptions.${option}`)}
            </label>
          ))}
        </div>
        <p className="text-muted-foreground text-xs">{t("mcphub.settings.preloadHint")}</p>
        {settings.preloadOverride && (
          <p role="status" className="text-xs">
            {t("mcphub.settings.preloadOverride", {
              value: t(`mcphub.settings.preloadOptions.${settings.preloadOverride}`),
            })}
          </p>
        )}
        {preload === "selected" && (
          <div className="flex max-h-40 flex-wrap gap-3 overflow-auto rounded-lg border p-3">
            {settings.preloadCandidates.length === 0 && selected.length === 0 && (
              <span className="text-muted-foreground">{t("mcphub.settings.preloadEmpty")}</span>
            )}
            {[...new Set([...settings.preloadCandidates, ...selected])].map((name) => (
              <label key={name} className="flex min-w-0 items-center gap-2">
                <input
                  type="checkbox"
                  checked={selected.includes(name)}
                  onChange={(event) =>
                    setSelected(
                      event.target.checked
                        ? [...selected, name]
                        : selected.filter((n) => n !== name)
                    )
                  }
                />
                <bdi className="break-all">{name}</bdi>
                {!settings.preloadCandidates.includes(name) && (
                  <span className="text-muted-foreground text-xs">
                    {t("mcphub.settings.preloadSkipped")}
                  </span>
                )}
              </label>
            ))}
          </div>
        )}
      </fieldset>

      {/* Idle timeout */}
      <div className="flex flex-col gap-1.5">
        <label className="text-sm font-medium" htmlFor="mcphub-idle-timeout">
          {t("mcphub.settings.idleTimeout")}
        </label>
        <div className="flex items-center gap-2">
          <Input
            id="mcphub-idle-timeout"
            type="number"
            min={30}
            max={3600}
            step={10}
            className="w-32 tabular-nums"
            value={idleTimeout}
            disabled={busy}
            aria-describedby="mcphub-idle-timeout-hint"
            onChange={(e) => setIdleTimeout(Number(e.target.value))}
          />
          <span id="mcphub-idle-timeout-hint" className="text-muted-foreground text-xs">
            {t("mcphub.settings.idleTimeoutHint")}
          </span>
        </div>
      </div>

      {/* Cache status */}
      <div className="border-border flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3">
        <div className="flex min-w-0 items-center gap-2">
          <Boxes className="text-muted-foreground size-4 shrink-0" aria-hidden />
          <span className="text-sm">
            {settings.cacheTools > 0
              ? t("mcphub.settings.cached", { count: settings.cacheTools })
              : t("mcphub.settings.noCache")}
          </span>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => void handleRebuild()}
          disabled={rebuilding || loading || loadError}
          aria-busy={rebuilding}
        >
          <RefreshCw className={cn("size-4", rebuilding && "animate-spin")} />
          {rebuilding ? t("mcphub.regenerating") : t("mcphub.settings.rebuild")}
        </Button>
      </div>

      {/* Save */}
      <div className="flex justify-end">
        <Button
          onClick={() => void handleSave()}
          disabled={busy || loadError || modeConflict || !settings}
        >
          {saving ? <Loader2 className="size-4 animate-spin" /> : null}
          {t("mcphub.settings.save")}
        </Button>
      </div>
    </div>
  );
}
