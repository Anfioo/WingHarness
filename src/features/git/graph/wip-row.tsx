import { useMemo } from "react";
import { Pencil } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { useRepo } from "@/features/git/repository-store";
import { GUTTER_GAP, laneX, REF_COL_WIDTH, ROW_HEIGHT } from "./graph-row";
import { useGraph } from "./store";
import { useUi } from "@/features/git/ui-store";
import { useAppTranslation } from "@/hooks/use-app-translation";

export function WipRow({
  gutterWidth,
  showRefs = true,
  refsWidth = REF_COL_WIDTH,
}: {
  gutterWidth: number;
  showRefs?: boolean;
  refsWidth?: number;
}) {
  const { t } = useAppTranslation();
  const status = useRepo((s) => s.status);
  const conflicts = useRepo((s) => s.conflicts);
  const select = useGraph((s) => s.select);
  const selectedOid = useGraph((s) => s.selectedOid);
  const closeCenterDiff = useUi((s) => s.closeCenterDiff);

  const counts = useMemo(() => {
    const files = status?.files ?? [];
    return {
      total: files.length,
      staged: files.filter((f) => f.staged).length,
      unstaged: files.filter((f) => f.unstaged).length,
      conflicted: conflicts.length,
    };
  }, [status, conflicts]);

  if (counts.total === 0) return null;

  const focusWorkingCopy = () => {
    select(null);
    closeCenterDiff();
  };

  const compactParts: string[] = [];
  if (counts.staged > 0) compactParts.push(t("gitRepo.graph.wip.staged", { count: counts.staged }));
  if (counts.unstaged > 0)
    compactParts.push(t("gitRepo.graph.wip.modified", { count: counts.unstaged }));
  const compactSummary = compactParts.join(" · ");
  const selected = selectedOid === null;
  const centerY = ROW_HEIGHT / 2;

  return (
    <div
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      aria-label={t("gitRepo.graph.wip.aria", { count: counts.total })}
      onClick={focusWorkingCopy}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          focusWorkingCopy();
        }
      }}
      className={cn(
        "group border-primary/40 bg-card @container sticky top-0 z-10 h-8 cursor-pointer border-b border-dashed transition-colors select-none",
        "focus-visible:ring-primary focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset"
      )}
    >
      <span
        aria-hidden
        className={cn(
          "pointer-events-none absolute inset-0",
          selected ? "bg-primary/10" : "group-hover:bg-muted"
        )}
      />
      <div
        className={cn(
          "relative z-[1] flex h-full items-center gap-2 pr-4",
          showRefs ? "pl-1" : "pl-4"
        )}
      >
        {showRefs && (
          <span className="-mr-2 h-full shrink-0" style={{ width: refsWidth }} aria-hidden />
        )}
        <svg
          width={gutterWidth}
          height={ROW_HEIGHT}
          className="shrink-0"
          style={{ marginRight: GUTTER_GAP }}
          aria-hidden
        >
          <line
            x1={laneX(0)}
            y1={centerY}
            x2={laneX(0)}
            y2={ROW_HEIGHT}
            stroke="var(--primary)"
            strokeWidth={2}
            strokeDasharray="3 3"
          />
          <circle
            cx={laneX(0)}
            cy={centerY}
            r={4.5}
            fill="var(--card)"
            stroke="var(--primary)"
            strokeWidth={2}
            strokeDasharray="3 2.5"
          />
        </svg>
        <Pencil className="text-primary size-3.5 shrink-0" />
        <span className="border-primary/50 text-primary rounded border border-dashed px-1.5 py-px text-[10px] font-semibold tracking-wide uppercase">
          {t("gitRepo.graph.wip.label")}
        </span>
        <span className="text-muted-foreground min-w-0 truncate">
          {t("gitRepo.graph.wip.changes", { count: counts.total })}
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-1">
          {counts.conflicted > 0 && (
            <Badge variant="destructive">
              {t("gitRepo.graph.wip.conflicted", { count: counts.conflicted })}
            </Badge>
          )}
          {compactSummary && (
            <Badge
              variant="outline"
              className="border-info/40 bg-info/15 text-info @min-[30rem]:hidden"
            >
              {compactSummary}
            </Badge>
          )}
          <span className="hidden items-center gap-1 @min-[30rem]:flex">
            {counts.staged > 0 && (
              <Badge variant="outline" className="border-success/40 bg-success/15 text-success">
                {t("gitRepo.graph.wip.staged", { count: counts.staged })}
              </Badge>
            )}
            {counts.unstaged > 0 && (
              <Badge variant="outline" className="border-info/40 bg-info/15 text-info">
                {t("gitRepo.graph.wip.modified", { count: counts.unstaged })}
              </Badge>
            )}
          </span>
          <span className="border-primary/40 text-primary hidden rounded-md border px-2 py-0.5 text-[11px] font-medium @min-[34rem]:inline-flex">
            {t("gitRepo.graph.wip.viewChanges")}
          </span>
        </span>
      </div>
    </div>
  );
}
