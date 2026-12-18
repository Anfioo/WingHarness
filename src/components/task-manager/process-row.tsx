// Ported from Argus (https://github.com/Ray-lea/Argus), AGPL-3.0-or-later.
// See docs/UPSTREAM_PROJECTS.md for the porting record.

// One virtualized line of the process table. Memoized on the fields it prints:
// a snapshot every second replaces every row object, but only rows whose
// visible values changed are re-rendered.

import { memo } from "react";
import { ChevronRight, Leaf } from "lucide-react";
import { processRowId } from "@/lib/task-manager/process-identity";
import type { ProcessTableRow } from "@/lib/task-manager/process-sections";
import { formatBytes, formatPercent, formatRate } from "@/components/task-manager/format";
import { ContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";
import { ProcessContextMenuContent, type ProcessActions } from "./process-context-menu";
import { ProcessIcon } from "./process-icon";

/** Shared by the header and every row, so the columns stay aligned. */
export const PROCESS_GRID_COLUMNS =
  "grid-cols-[minmax(180px,1fr)_56px_64px_84px_84px_84px_84px_60px_64px_64px]";
/** The same grid with the per-process network column; only shown with a service. */
export const PROCESS_GRID_COLUMNS_WITH_NET =
  "grid-cols-[minmax(180px,1fr)_56px_64px_84px_84px_84px_84px_60px_84px_64px_64px]";

export function processGridColumns(showNetwork: boolean): string {
  return showNetwork ? PROCESS_GRID_COLUMNS_WITH_NET : PROCESS_GRID_COLUMNS;
}

/** How far one tree level indents, and the depth where the indent stops. */
const INDENT_NEAR_PX = 14;
const INDENT_FAR_PX = 4;
const NEAR_DEPTH = 3;
const MAX_INDENT_DEPTH = 8;

/** Deep trees keep the hierarchy marker but spend less room on indentation. */
function indentFor(depth: number): number {
  const clamped = Math.min(depth, MAX_INDENT_DEPTH);
  const near = Math.min(clamped, NEAR_DEPTH);
  const far = Math.max(clamped - NEAR_DEPTH, 0);
  return 8 + near * INDENT_NEAR_PX + far * INDENT_FAR_PX;
}

/** The secondary description is dropped only when the tree is already deep. */
const DETAIL_MAX_DEPTH = 2;

export type ProcessRowViewProps = {
  row: ProcessTableRow;
  rowIndex: number;
  active: boolean;
  gridFocused: boolean;
  selected: boolean;
  showNetwork: boolean;
  actions: ProcessActions;
  onActivate: (row: ProcessTableRow) => void;
  onSelect: (row: ProcessTableRow) => void;
  onToggle: (row: ProcessTableRow) => void;
  onMenuClose: () => void;
};

function ProcessRowViewComponent({
  row,
  rowIndex,
  active,
  gridFocused,
  selected,
  showNetwork,
  actions,
  onActivate,
  onSelect,
  onToggle,
  onMenuClose,
}: ProcessRowViewProps) {
  const { t } = useAppTranslation();
  const group = row.kind === "group";
  const detail = row.detail ?? (row.label !== row.process.name ? row.process.name : null);
  const netColumn = showNetwork ? 9 : null;
  const threadsColumn = showNetwork ? 10 : 9;
  const handlesColumn = threadsColumn + 1;

  const content = (
    <div
      id={processRowId(row.key)}
      role="row"
      aria-rowindex={rowIndex + 2}
      aria-selected={selected}
      aria-level={row.depth + 1}
      aria-expanded={row.expandable ? row.expanded : undefined}
      tabIndex={-1}
      onClick={(event) => {
        event.stopPropagation();
        onActivate(row);
        if (group) onToggle(row);
        else onSelect(row);
      }}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        if (group) onToggle(row);
        else onSelect(row);
      }}
      className={cn(
        "border-border/50 grid h-8 cursor-default items-center border-b text-xs transition-colors",
        processGridColumns(showNetwork),
        selected ? "bg-accent text-accent-foreground" : "hover:bg-muted/50",
        active && gridFocused && "ring-foreground/70 relative z-[1] ring-2 ring-inset",
        row.suspended && "text-muted-foreground"
      )}
    >
      <div
        role="gridcell"
        aria-colindex={1}
        className="flex min-w-0 items-center gap-1.5 pr-2"
        style={{ paddingLeft: `${indentFor(row.depth)}px` }}
      >
        {row.expandable ? (
          <button
            type="button"
            tabIndex={-1}
            aria-label={t(
              row.expanded ? "taskManager.process.collapse" : "taskManager.process.expand"
            )}
            aria-expanded={row.expanded}
            onClick={(event) => {
              event.stopPropagation();
              onActivate(row);
              onToggle(row);
            }}
            className="text-muted-foreground hover:text-foreground flex size-5 shrink-0 items-center justify-center rounded"
          >
            <ChevronRight
              className={cn("size-3.5 transition-transform", row.expanded && "rotate-90")}
            />
          </button>
        ) : (
          <span className="w-5 shrink-0" aria-hidden />
        )}
        <ProcessIcon process={row.process} />
        <span
          className="min-w-0 truncate font-medium"
          title={`${row.label}\n${row.process.path ?? row.process.name}`}
        >
          {row.label}
        </span>
        {group && (
          <span className="bg-secondary text-secondary-foreground shrink-0 rounded px-1.5 font-mono text-[10px] tabular-nums">
            {row.count}
          </span>
        )}
        {detail && row.depth <= DETAIL_MAX_DEPTH && (
          <span className="text-muted-foreground min-w-0 truncate">{detail}</span>
        )}
        {row.efficiency > 0 && (
          <Leaf
            aria-label={t("taskManager.process.efficiency")}
            className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400"
          />
        )}
        {row.suspended && (
          <span className="bg-secondary text-secondary-foreground shrink-0 rounded px-1 text-[10px]">
            {t("taskManager.process.status.suspended")}
          </span>
        )}
      </div>

      <div
        role="gridcell"
        aria-colindex={2}
        className="text-muted-foreground truncate px-2 text-right font-mono tabular-nums"
      >
        {group ? "—" : row.process.pid}
      </div>
      <div role="gridcell" aria-colindex={3} className="px-2 text-right font-mono tabular-nums">
        {formatPercent(row.cpu)}
      </div>
      <div role="gridcell" aria-colindex={4} className="px-2 text-right font-mono tabular-nums">
        {formatBytes(row.mem)}
      </div>
      <div
        role="gridcell"
        aria-colindex={5}
        className={cn(
          "truncate px-2 text-right font-mono tabular-nums",
          row.diskRead === null && "text-muted-foreground"
        )}
        title={row.diskRead === null ? t("taskManager.process.column.diskUnavailable") : undefined}
      >
        {row.diskRead === null ? "—" : formatRate(row.diskRead)}
      </div>
      <div
        role="gridcell"
        aria-colindex={6}
        className={cn(
          "truncate px-2 text-right font-mono tabular-nums",
          row.diskWrite === null && "text-muted-foreground"
        )}
        title={row.diskWrite === null ? t("taskManager.process.column.diskUnavailable") : undefined}
      >
        {row.diskWrite === null ? "—" : formatRate(row.diskWrite)}
      </div>
      <div role="gridcell" aria-colindex={7} className="px-2 text-right font-mono tabular-nums">
        {formatRate(row.io)}
      </div>
      <div
        role="gridcell"
        aria-colindex={8}
        className="px-2 text-right font-mono tabular-nums"
        title={row.gpuEngine ?? undefined}
      >
        {formatPercent(row.gpu)}
      </div>
      {netColumn !== null && (
        <div
          role="gridcell"
          aria-colindex={netColumn}
          className="text-muted-foreground truncate px-2 text-right font-mono tabular-nums"
          title={t("taskManager.process.netRates", {
            sent: formatRate(row.netSent),
            received: formatRate(row.netReceived),
          })}
        >
          {formatRate(row.netSent + row.netReceived)}
        </div>
      )}
      <div
        role="gridcell"
        aria-colindex={threadsColumn}
        className="text-muted-foreground px-2 text-right font-mono tabular-nums"
      >
        {row.threads.toLocaleString()}
      </div>
      <div
        role="gridcell"
        aria-colindex={handlesColumn}
        className="text-muted-foreground px-2 text-right font-mono tabular-nums"
      >
        {row.handles.toLocaleString()}
      </div>
    </div>
  );

  if (group) return content;

  return (
    <ContextMenu>
      <ContextMenuTrigger
        asChild
        onContextMenu={() => {
          onActivate(row);
          onSelect(row);
        }}
      >
        {content}
      </ContextMenuTrigger>
      <ProcessContextMenuContent
        process={row.process}
        actions={actions}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onMenuClose();
        }}
      />
    </ContextMenu>
  );
}

function sameRow(previous: ProcessRowViewProps, next: ProcessRowViewProps): boolean {
  const left = previous.row;
  const right = next.row;
  return (
    previous.rowIndex === next.rowIndex &&
    previous.active === next.active &&
    previous.gridFocused === next.gridFocused &&
    previous.selected === next.selected &&
    previous.showNetwork === next.showNetwork &&
    previous.actions === next.actions &&
    previous.onActivate === next.onActivate &&
    previous.onSelect === next.onSelect &&
    previous.onToggle === next.onToggle &&
    previous.onMenuClose === next.onMenuClose &&
    left.key === right.key &&
    left.label === right.label &&
    left.detail === right.detail &&
    left.depth === right.depth &&
    left.kind === right.kind &&
    left.count === right.count &&
    left.expandable === right.expandable &&
    left.expanded === right.expanded &&
    left.cpu === right.cpu &&
    left.mem === right.mem &&
    left.diskRead === right.diskRead &&
    left.diskWrite === right.diskWrite &&
    left.io === right.io &&
    left.netSent === right.netSent &&
    left.netReceived === right.netReceived &&
    left.gpu === right.gpu &&
    left.gpuEngine === right.gpuEngine &&
    left.threads === right.threads &&
    left.handles === right.handles &&
    left.suspended === right.suspended &&
    left.efficiency === right.efficiency &&
    left.process.pid === right.process.pid &&
    left.process.path === right.process.path &&
    left.process.icon === right.process.icon &&
    left.process.webView?.hostIcon === right.process.webView?.hostIcon &&
    left.process.efficiency === right.process.efficiency
  );
}

export const ProcessRowView = memo(ProcessRowViewComponent, sameRow);
