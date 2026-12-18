import { useEffect, useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";

export type DeletePreviewItem = {
  key: string;
  /** Full path, always selectable and wrapped so long paths stay reviewable. */
  path: string;
  /** Short label such as "To delete", "Kept", or a leftover type. */
  meta?: string;
  /** Right-aligned detail such as the entry size. */
  detail?: string;
  /** Marks a copy that stays behind rather than one being deleted. */
  retained?: boolean;
};

type DeletePreviewProps = {
  items: DeletePreviewItem[];
  /** Rows shown before expanding; defaults to four. */
  initialCount?: number;
  className?: string;
};

/** Reviewable list of permanent-delete targets shared by the systools tools. */
export function DeletePreview({ items, initialCount = 4, className }: DeletePreviewProps) {
  const { t } = useAppTranslation();
  const [expanded, setExpanded] = useState(false);
  const signature = useMemo(() => items.map((item) => item.key).join("\u0000"), [items]);

  useEffect(() => {
    setExpanded(false);
  }, [signature]);

  if (items.length === 0) return null;

  const single = items.length === 1;
  const visible = single || expanded ? items : items.slice(0, initialCount);
  const hiddenCount = items.length - visible.length;

  return (
    <div className={cn("min-w-0 space-y-1.5", className)}>
      <ul className="divide-y rounded-md border text-[11px]">
        {visible.map((item) => (
          <li key={item.key} className="flex items-start gap-2 px-3 py-1.5">
            {item.meta ? (
              <Badge
                variant={item.retained ? "secondary" : "outline"}
                className="mt-0.5 shrink-0 text-[10px] leading-4"
              >
                {item.meta}
              </Badge>
            ) : null}
            <span
              className={cn(
                "min-w-0 flex-1 break-all select-text",
                item.retained ? "text-muted-foreground" : "text-foreground"
              )}
            >
              {item.path}
            </span>
            {item.detail ? (
              <span className="text-muted-foreground shrink-0 tabular-nums">{item.detail}</span>
            ) : null}
          </li>
        ))}
      </ul>
      {!single && (items.length > initialCount || expanded) ? (
        <div className="flex items-center justify-between gap-2">
          <Button
            variant="ghost"
            size="xs"
            aria-expanded={expanded}
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded
              ? t("systools.common.deletePreview.showFewer")
              : t("systools.common.deletePreview.showAll", { count: items.length })}
          </Button>
          {!expanded && hiddenCount > 0 ? (
            <span className="text-muted-foreground text-[10px] tabular-nums">
              {t("systools.common.deletePreview.more", { count: hiddenCount })}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
