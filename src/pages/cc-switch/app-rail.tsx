import { AppGlyph } from "@/components/icons/app-glyph";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { AppId } from "@/commands/services/ccs/types";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";
import { APP_DISPLAY } from "./app-meta";

interface AppRailProps {
  apps: AppId[];
  current: AppId | null;
  onSelect: (app: AppId) => void;
  disabled?: boolean;
}

/** Keep the enabled apps in a vertical rail even when only icons fit. */
export function AppRail({ apps, current, onSelect, disabled }: AppRailProps) {
  const { t } = useAppTranslation();

  if (apps.length === 0) return null;

  return (
    <aside
      className="flex w-16 shrink-0 flex-col gap-1.5 overflow-x-hidden overflow-y-auto p-1 @min-[30rem]:w-40 @2xl:w-52"
      aria-label={t("cc-switch.provider.title")}
    >
      {apps.map((app) => {
        const display = APP_DISPLAY[app];
        const active = app === current;
        return (
          <Tooltip key={app} delayDuration={250}>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={display.name}
                aria-current={active ? "page" : undefined}
                disabled={disabled}
                onClick={() => onSelect(app)}
                className={cn(
                  "flex shrink-0 items-center justify-center gap-1.5 rounded-lg border py-1.5 text-left text-xs transition-colors @min-[30rem]:justify-start @min-[30rem]:px-1.5 @2xl:gap-2 @2xl:p-2 @2xl:text-sm",
                  "focus-visible:outline-foreground focus-visible:outline-2 focus-visible:outline-offset-2 disabled:pointer-events-none disabled:opacity-60",
                  active
                    ? "border-primary/40 bg-primary/10 text-foreground"
                    : "text-muted-foreground hover:bg-accent hover:text-foreground border-transparent"
                )}
              >
                <span
                  className={cn(
                    "flex size-7 shrink-0 items-center justify-center rounded-md",
                    display.color
                  )}
                >
                  <AppGlyph app={app} className="size-4" />
                </span>
                <span
                  className={cn(
                    "hidden min-w-0 truncate @min-[30rem]:block",
                    active && "font-medium"
                  )}
                >
                  {display.name}
                </span>
              </button>
            </TooltipTrigger>
            <TooltipContent side="right" sideOffset={6}>
              {display.name} · {t(`cc-switch.app.${app}.description`)}
            </TooltipContent>
          </Tooltip>
        );
      })}
    </aside>
  );
}
