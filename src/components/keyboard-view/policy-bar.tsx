// Collection policy switches and the status banners for paused, unsupported
// platforms and a hook that is expected to be running but is not.

import { AlertTriangle, PauseCircle } from "lucide-react";
import type { CollectionStatus, StatsSettings } from "@/commands";
import { Switch } from "@/components/ui/switch";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";

export type PolicyBarProps = {
  settings: StatsSettings;
  collection: CollectionStatus;
  busy: boolean;
  onUpdate: (patch: Partial<StatsSettings>) => Promise<void> | void;
};

export function PolicyBar({
  settings,
  collection,
  busy,
  onUpdate,
}: PolicyBarProps): React.ReactElement {
  const { t } = useAppTranslation();
  const supported = collection.platformSupported;
  const enabledSwitchDisabled = busy || !supported;
  const repeatSwitchDisabled = busy || !settings.enabled;
  const notRunning = settings.enabled && !collection.hookRunning;

  const banner = !supported
    ? {
        icon: AlertTriangle,
        tone: "border-destructive/40 bg-destructive/5",
        text: t("keyboardView.policy.unsupported"),
      }
    : !settings.enabled
      ? {
          icon: PauseCircle,
          tone: "border-border bg-muted/50",
          text: t("keyboardView.policy.pausedBanner"),
        }
      : notRunning
        ? {
            icon: AlertTriangle,
            tone: "border-destructive/40 bg-destructive/5",
            text: t("keyboardView.policy.notRunning"),
          }
        : null;

  return (
    <section className="bg-card border-border flex flex-col gap-3 rounded-xl border p-4 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-3">
            <Switch
              id="keyboard-view-enabled"
              checked={settings.enabled}
              disabled={enabledSwitchDisabled}
              onCheckedChange={(checked) => void onUpdate({ enabled: checked })}
            />
            <label
              htmlFor="keyboard-view-enabled"
              className={cn(
                "text-sm font-medium",
                enabledSwitchDisabled ? "opacity-50" : "cursor-pointer"
              )}
            >
              {t("keyboardView.policy.enabled")}
            </label>
          </div>
          <p className="text-muted-foreground text-xs">{t("keyboardView.policy.enabledHint")}</p>
        </div>

        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-3">
            <Switch
              id="keyboard-view-count-repeat"
              checked={settings.countKeyRepeat}
              disabled={repeatSwitchDisabled}
              onCheckedChange={(checked) => void onUpdate({ countKeyRepeat: checked })}
            />
            <label
              htmlFor="keyboard-view-count-repeat"
              className={cn(
                "text-sm font-medium",
                repeatSwitchDisabled ? "opacity-50" : "cursor-pointer"
              )}
            >
              {t("keyboardView.policy.countKeyRepeat")}
            </label>
          </div>
          <p className="text-muted-foreground text-xs">
            {t("keyboardView.policy.countKeyRepeatHint")}
          </p>
        </div>
      </div>

      {banner && (
        <div
          role={banner.icon === AlertTriangle ? "alert" : "status"}
          className={cn("flex items-center gap-2 rounded-lg border px-3 py-2 text-xs", banner.tone)}
        >
          <banner.icon className="size-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">{banner.text}</span>
        </div>
      )}
    </section>
  );
}
