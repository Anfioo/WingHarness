import { AlertTriangle } from "lucide-react";
import type { PlanItem, Sensitivity } from "@/commands";
import { cn } from "@/lib/utils";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { Badge } from "@/components/ui/badge";
import { formatBytes } from "../format";

const SENSITIVITY_CLASS: Record<Sensitivity, string> = {
  public: "border-transparent bg-muted text-foreground",
  normal: "border-transparent bg-secondary text-secondary-foreground",
  private: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400",
  secret: "border-transparent bg-destructive text-white",
};

type ItemRowProps = {
  item: PlanItem;
  checked: boolean;
  disabled: boolean;
  /** A plan-level warning addressed to this item, shown beside its own. */
  warning: string | null;
  onToggle: () => void;
};

/**
 * One selectable item: its translated title and note, how sensitive it is,
 * what it weighs and why it might not be offered.
 *
 * `disabled` covers both the running task and an item the scan could not
 * reach; a required item is always checked and can never be unchecked.
 */
export function ItemRow({ item, checked, disabled, warning, onToggle }: ItemRowProps) {
  const { t } = useAppTranslation();
  const title = t(`backup.item.${item.id}.title`, { defaultValue: item.id });
  const note = t(`backup.item.${item.id}.note`, { defaultValue: item.note });
  const unavailable = !item.selectable;

  return (
    <label
      className={cn(
        "flex items-start gap-3 rounded-md border p-3 transition-colors",
        disabled || unavailable ? "opacity-60" : "hover:bg-accent/30 cursor-pointer"
      )}
    >
      <input
        type="checkbox"
        className="accent-primary mt-0.5 size-4 shrink-0"
        checked={checked}
        disabled={disabled || unavailable || item.required}
        onChange={onToggle}
      />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium">{title}</span>
          <Badge className={SENSITIVITY_CLASS[item.sensitivity]}>
            {t(`backup.sensitivity.${item.sensitivity}`, {
              defaultValue: item.sensitivity.charAt(0).toUpperCase() + item.sensitivity.slice(1),
            })}
          </Badge>
        </div>
        <p className="text-muted-foreground mt-0.5 text-xs">{note}</p>
        {item.warning && (
          <p className="text-foreground mt-1 flex items-start gap-1.5 text-xs">
            <AlertTriangle className="text-muted-foreground mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 break-words">{item.warning}</span>
          </p>
        )}
        {warning && (
          <p className="text-foreground mt-1 flex items-start gap-1.5 text-xs">
            <AlertTriangle className="text-muted-foreground mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 break-words">{warning}</span>
          </p>
        )}
      </div>
      <div className="text-muted-foreground shrink-0 text-right text-xs">
        <div>{formatBytes(item.size)}</div>
        <div className="mt-0.5">
          {item.fileCount} {t("backup.plan.files")}
        </div>
      </div>
    </label>
  );
}
