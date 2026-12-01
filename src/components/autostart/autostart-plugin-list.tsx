// The plugins that can start with the app: one switch per installed and enabled
// plugin, or the reason why there is nothing to list.

import type { AutostartStatus } from "@/commands";
import { Switch } from "@/components/ui/switch";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { AutostartField } from "./autostart-layout";

type AutostartPluginListProps = {
  plugins: AutostartStatus["plugins"];
  /** The plugin ids saved in `config.modules.plugins`. */
  selected: string[];
  saving: boolean;
  onToggle: (id: string, enabled: boolean) => void;
};

/**
 * The backend only reports installed and enabled plugins, so every row can be
 * started. There is no master switch: an empty list is explained instead.
 */
export function AutostartPluginList({
  plugins,
  selected,
  saving,
  onToggle,
}: AutostartPluginListProps) {
  const { t } = useAppTranslation();

  return (
    <div className="space-y-2">
      <AutostartField
        label={t("autostart.modules.plugins")}
        hint={t("autostart.modules.pluginsHint")}
      />
      {plugins.length === 0 ? (
        <p className="text-muted-foreground text-xs">
          {t("autostart.reason.plugins-none-enabled")}
        </p>
      ) : (
        <ul className="max-h-64 space-y-2 overflow-y-auto rounded-md border px-3 py-2">
          {plugins.map((plugin) => (
            <li key={plugin.id} className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm break-words">{plugin.name}</p>
                {plugin.version && (
                  <p className="text-muted-foreground text-xs break-words">{plugin.version}</p>
                )}
              </div>
              <Switch
                checked={selected.includes(plugin.id)}
                disabled={saving}
                aria-label={plugin.name}
                onCheckedChange={(value) => onToggle(plugin.id, value)}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
