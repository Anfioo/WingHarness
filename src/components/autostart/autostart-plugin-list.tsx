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
        <p className="text-muted-foreground ms-6 text-xs">
          {t("autostart.reason.plugins-none-enabled")}
        </p>
      ) : (
        <ul className="ms-6 max-h-64 space-y-2 overflow-y-auto rounded-md border p-2">
          {plugins.map((plugin) => (
            <li key={plugin.id} className="flex items-start justify-between gap-3 px-1">
              <div className="min-w-0 space-y-0.5">
                <p className="text-sm leading-5 break-words">{plugin.name}</p>
                {plugin.version && (
                  <p className="text-muted-foreground text-xs break-words">{plugin.version}</p>
                )}
              </div>
              <div className="flex h-5 shrink-0 items-center">
                <Switch
                  checked={selected.includes(plugin.id)}
                  disabled={saving}
                  aria-label={plugin.name}
                  onCheckedChange={(value) => onToggle(plugin.id, value)}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
