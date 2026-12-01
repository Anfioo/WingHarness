import { useMemo } from "react";
import type { PlanItem } from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { Skeleton } from "@/components/ui/skeleton";
import { formatBytes } from "./format";
import { ItemRow } from "./item-row";

/** The order the catalog's groups are shown in; unknown groups follow. */
const GROUP_ORDER = ["core", "content", "workspace", "dev", "connection", "platform", "ai"];

const SCOOP_PERSIST_IDS = ["dev.scoopPersist", "dev.scoopPersistGlobal"];
const SCOOP_PLUGINS_ITEM = "dev.pluginsPersist";

type ItemListProps = {
  items: PlanItem[];
  selected: Set<string>;
  selectedBytes: number;
  loading: boolean;
  disabled: boolean;
  onToggle: (id: string) => void;
};

/**
 * The plan's items grouped by area, with the one cross-item warning the UI
 * owns: Scoop app data replaces the whole persist folder, which would move the
 * plugin data into the `.whbak` copy unless it is selected too.
 */
export function ItemList({
  items,
  selected,
  selectedBytes,
  loading,
  disabled,
  onToggle,
}: ItemListProps) {
  const { t } = useAppTranslation();

  const groups = useMemo(() => {
    const byGroup = new Map<string, PlanItem[]>();
    for (const item of items) {
      const bucket = byGroup.get(item.group);
      if (bucket) bucket.push(item);
      else byGroup.set(item.group, [item]);
    }
    const ordered = GROUP_ORDER.flatMap((group) =>
      byGroup.has(group) ? [{ group, items: byGroup.get(group) ?? [] }] : []
    );
    for (const [group, members] of byGroup) {
      if (!GROUP_ORDER.includes(group)) ordered.push({ group, items: members });
    }
    return ordered;
  }, [items]);

  const scoopWarning =
    (SCOOP_PERSIST_IDS.some((id) => selected.has(id)) && !selected.has(SCOOP_PLUGINS_ITEM)) ||
    false;

  if (loading) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-5 w-32" />
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold">{t("backup.plan.title")}</h2>
        <span className="text-muted-foreground text-xs">
          {t("backup.plan.selected", { count: selected.size })} · {formatBytes(selectedBytes)}
        </span>
      </div>

      {items.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t("backup.plan.empty")}</p>
      ) : (
        groups.map(({ group, items: members }) => (
          <section key={group} className="space-y-2">
            <h3 className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
              {t(`backup.group.${group}`, { defaultValue: group })}
            </h3>
            <div className="space-y-2">
              {members.map((item) => (
                <ItemRow
                  key={item.id}
                  item={item}
                  checked={selected.has(item.id)}
                  disabled={disabled}
                  onToggle={() => onToggle(item.id)}
                />
              ))}
            </div>
          </section>
        ))
      )}

      {scoopWarning && (
        <p className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-700 dark:text-amber-400">
          {t("backup.warning.scoopPersistReplacesPlugins")}
        </p>
      )}
    </div>
  );
}
