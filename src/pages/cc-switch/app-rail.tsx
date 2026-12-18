import { AppGlyph } from "@/components/icons/app-glyph";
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

/**
 * The left-hand rail of apps shown on the provider page.
 *
 * Only the apps enabled in Settings are rendered (the caller passes the visible
 * list). When the page container is wide it is a fixed-width vertical column
 * with its own scroll; when narrower it collapses into a horizontal scroller so
 * the nineteen entries never squeeze the provider grid.
 */
export function AppRail({ apps, current, onSelect, disabled }: AppRailProps) {
  const { t } = useAppTranslation();

  if (apps.length === 0) return null;

  return (
    <aside
      className="flex shrink-0 gap-1.5 overflow-x-auto pb-1 @lg:max-h-[80vh] @lg:w-52 @lg:flex-col @lg:overflow-x-hidden @lg:overflow-y-auto @lg:pb-0"
      aria-label={t("cc-switch.provider.title")}
    >
      {apps.map((app) => {
        const display = APP_DISPLAY[app];
        const active = app === current;
        return (
          <button
            key={app}
            type="button"
            title={display.name}
            aria-current={active ? "page" : undefined}
            disabled={disabled}
            onClick={() => onSelect(app)}
            className={cn(
              "flex shrink-0 items-center gap-2 rounded-lg border px-2.5 py-2 text-left text-sm transition-colors @lg:w-full",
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
            <span className={cn("truncate", active && "font-medium")} title={display.name}>
              {display.name}
            </span>
          </button>
        );
      })}
    </aside>
  );
}
