import { useMemo } from "react";
import { AlertTriangle } from "lucide-react";
import type { BackupWarning, PlanItem } from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { Skeleton } from "@/components/ui/skeleton";
import { formatBytes } from "../format";
import { ItemRow } from "./item-row";

/** The order the catalog's groups are shown in; unknown groups follow. */
const GROUP_ORDER = ["core", "content", "workspace", "dev", "connection", "platform", "ai"];

const SCOOP_PERSIST_IDS = ["dev.scoopPersist", "dev.scoopPersistGlobal"];
const SCOOP_PLUGINS_ITEM = "dev.pluginsPersist";

type ItemListProps = {
  items: PlanItem[];
  warnings: BackupWarning[];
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
  warnings,
  selected,
  selectedBytes,
  loading,
  disabled,
  onToggle,
}: ItemListProps) {
  const { t } = useAppTranslation();

  // The scan reports a missing item on the plan, not on the item, so the rows
  // pick their warnings up by id.
  const warningByItem = useMemo(() => {
    const byItem = new Map<string, string>();
    for (const warning of warnings) {
      if (!warning.itemId || !warning.detail) continue;
      const current = byItem.get(warning.itemId);
      byItem.set(warning.itemId, current ? `${current} ${warning.detail}` : warning.detail);
    }
    return byItem;
  }, [warnings]);

  const planWarnings = useMemo(
    () =>
      warnings.flatMap((warning) => (!warning.itemId && warning.detail ? [warning.detail] : [])),
    [warnings]
  );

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
                  warning={warningByItem.get(item.id) ?? null}
                  onToggle={() => onToggle(item.id)}
                />
              ))}
            </div>
          </section>
        ))
      )}

      {planWarnings.length > 0 && (
        <div className="space-y-1">
          <h3 className="text-muted-foreground text-xs font-medium">{t("backup.plan.warning")}</h3>
          {planWarnings.map((detail, index) => (
            <p key={index} className="text-foreground flex items-start gap-1.5 text-xs">
              <AlertTriangle
                className="text-muted-foreground mt-0.5 size-3.5 shrink-0"
                aria-hidden
              />
              <span className="min-w-0 break-words">{detail}</span>
            </p>
          ))}
        </div>
      )}

      {scoopWarning && (
        <p className="border-border bg-muted/40 text-foreground flex items-start gap-2 rounded-md border p-3 text-xs">
          <AlertTriangle className="text-muted-foreground mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span className="min-w-0 break-words">
            {t("backup.warning.scoopPersistReplacesPlugins")}
          </span>
        </p>
      )}
    </div>
  );
}
