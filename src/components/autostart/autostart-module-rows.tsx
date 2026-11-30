// The modules that can start with the app: the four built-in ones plus the
// plugin list, placed between Mail and Codeg to match the startup order.

import { Code2, Mail, Network, Zap, type LucideIcon } from "lucide-react";
import type { AutostartConfig, AutostartModule, AutostartStatus, ModuleState } from "@/commands";
import { Switch } from "@/components/ui/switch";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { AutostartField, AutostartGroup } from "./autostart-layout";
import { AutostartPluginList } from "./autostart-plugin-list";

type BuiltinModule = Exclude<AutostartModule, "plugins">;

type ModuleRowSpec = {
  module: BuiltinModule;
  labelKey: string;
  hintKey: string;
  icon: LucideIcon;
};

const ROWS_BEFORE_PLUGINS: ModuleRowSpec[] = [
  {
    module: "clash",
    labelKey: "autostart.modules.clash",
    hintKey: "autostart.modules.clashHint",
    icon: Zap,
  },
  {
    module: "frp",
    labelKey: "autostart.modules.frp",
    hintKey: "autostart.modules.frpHint",
    icon: Network,
  },
  {
    module: "mail",
    labelKey: "autostart.modules.mail",
    hintKey: "autostart.modules.mailHint",
    icon: Mail,
  },
];

const ROWS_AFTER_PLUGINS: ModuleRowSpec[] = [
  {
    module: "codeg",
    labelKey: "autostart.modules.codeg",
    hintKey: "autostart.modules.codegHint",
    icon: Code2,
  },
];

type AutostartModuleRowsProps = {
  config: AutostartConfig;
  status: AutostartStatus;
  saving: boolean;
  onModuleChange: (module: BuiltinModule, value: boolean) => void;
  onPluginChange: (id: string, enabled: boolean) => void;
};

type ModuleRowProps = {
  spec: ModuleRowSpec;
  checked: boolean;
  state: ModuleState;
  saving: boolean;
  onChange: (value: boolean) => void;
};

/**
 * An unavailable module can still be switched off: only turning one on is
 * blocked, so a module that became unavailable after it was enabled is never
 * locked on. The reason stays visible while it is on.
 */
function ModuleRow({ spec, checked, state, saving, onChange }: ModuleRowProps) {
  const { t } = useAppTranslation();
  const Icon = spec.icon;
  const disabled = saving || (!state.available && !checked);

  return (
    <AutostartField
      label={t(spec.labelKey)}
      hint={t(spec.hintKey)}
      icon={<Icon className="text-muted-foreground size-4 shrink-0" />}
      control={
        <Switch
          checked={checked}
          disabled={disabled}
          aria-label={t(spec.labelKey)}
          onCheckedChange={onChange}
        />
      }
    >
      {state.reason && (
        <p className="text-muted-foreground text-xs">{t(`autostart.reason.${state.reason}`)}</p>
      )}
    </AutostartField>
  );
}

export function AutostartModuleRows({
  config,
  status,
  saving,
  onModuleChange,
  onPluginChange,
}: AutostartModuleRowsProps) {
  const { t } = useAppTranslation();

  const renderRow = (spec: ModuleRowSpec) => (
    <ModuleRow
      key={spec.module}
      spec={spec}
      checked={config.modules[spec.module]}
      state={status.availability[spec.module]}
      saving={saving}
      onChange={(value) => onModuleChange(spec.module, value)}
    />
  );

  return (
    <AutostartGroup
      title={t("autostart.modules.title")}
      description={t("autostart.modules.description")}
    >
      <div className="space-y-4">
        {ROWS_BEFORE_PLUGINS.map(renderRow)}
        <AutostartPluginList
          plugins={status.plugins}
          selected={config.modules.plugins}
          saving={saving}
          onToggle={onPluginChange}
        />
        {ROWS_AFTER_PLUGINS.map(renderRow)}
      </div>
    </AutostartGroup>
  );
}
