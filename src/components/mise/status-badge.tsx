// Small pill that states a health level, used by metric cards, signals and the
// history rows. The label defaults to the level's name so callers only pass one
// when they are showing a status that is not the level itself. The wording
// carries the meaning; the level colour stays on the dot and the border so the
// text keeps the paired foreground contrast in every theme.

import type { MiseHealthLevel } from "@/commands";
import type { StatusBadgeProps } from "@/components/mise/props";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { levelLabelKey } from "@/lib/mise/format";
import { cn } from "@/lib/utils";

const LEVEL_CLASS: Record<MiseHealthLevel, string> = {
  healthy: "border-emerald-500/40 bg-emerald-500/10",
  info: "border-sky-500/40 bg-sky-500/10",
  warning: "border-amber-500/40 bg-amber-500/10",
  critical: "border-destructive/40 bg-destructive/10",
};

const LEVEL_DOT: Record<MiseHealthLevel, string> = {
  healthy: "bg-emerald-600 dark:bg-emerald-400",
  info: "bg-sky-600 dark:bg-sky-400",
  warning: "bg-amber-600 dark:bg-amber-400",
  critical: "bg-destructive dark:bg-red-400",
};

export function StatusBadge({ level, label }: StatusBadgeProps) {
  const { t } = useAppTranslation();

  return (
    <span
      className={cn(
        "text-foreground inline-flex w-fit items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium whitespace-nowrap",
        LEVEL_CLASS[level]
      )}
    >
      <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", LEVEL_DOT[level])} />
      {label ?? t(levelLabelKey(level))}
    </span>
  );
}
