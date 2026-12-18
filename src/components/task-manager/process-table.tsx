// Ported from Argus (https://github.com/Ray-lea/Argus), AGPL-3.0-or-later.
// See docs/UPSTREAM_PROJECTS.md for the porting record.

// The virtualized process table: one sticky header, then only the rows near
// the viewport. The three views differ in their rows, never in this component.
// The grid keeps one focus stop and tracks the active row by its stable key.

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDown, ArrowUp } from "lucide-react";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { processRowId } from "@/lib/task-manager/process-identity";
import {
  SORT_DESC_FIRST,
  type ProcessSort,
  type ProcessSortKey,
  type ProcessTableRow,
} from "@/lib/task-manager/process-sections";
import { cn } from "@/lib/utils";
import type { ProcessActions } from "./process-context-menu";
import { ProcessRowView, processGridColumns } from "./process-row";

const ROW_HEIGHT = 32;
/** The sticky header sits above the rows inside the same scroller. */
const HEADER_HEIGHT = 32;

type Column = {
  key: ProcessSortKey | null;
  labelKey: string;
  align: "left" | "right";
};

const COLUMNS: readonly Column[] = [
  { key: "name", labelKey: "taskManager.process.column.name", align: "left" },
  { key: "pid", labelKey: "taskManager.process.column.pid", align: "right" },
  { key: "cpu", labelKey: "taskManager.process.column.cpu", align: "right" },
  { key: "mem", labelKey: "taskManager.process.column.mem", align: "right" },
  { key: "diskRead", labelKey: "taskManager.process.column.diskRead", align: "right" },
  { key: "diskWrite", labelKey: "taskManager.process.column.diskWrite", align: "right" },
  { key: "io", labelKey: "taskManager.process.column.io", align: "right" },
  { key: "gpu", labelKey: "taskManager.process.column.gpu", align: "right" },
  { key: "threads", labelKey: "taskManager.process.column.threads", align: "right" },
  { key: "handles", labelKey: "taskManager.process.column.handles", align: "right" },
];

/** Only measured with the privileged service; hidden rather than shown empty. */
const NET_COLUMN: Column = {
  key: "net",
  labelKey: "taskManager.process.column.net",
  align: "right",
};

function columnsFor(showNetwork: boolean): readonly Column[] {
  if (!showNetwork) return COLUMNS;
  const gpuIndex = COLUMNS.findIndex((column) => column.key === "gpu");
  return [...COLUMNS.slice(0, gpuIndex + 1), NET_COLUMN, ...COLUMNS.slice(gpuIndex + 1)];
}

export type ProcessTableHandle = {
  focusActive: () => void;
  focusRow: (key: string) => void;
};

export type ProcessTableProps = {
  rows: ProcessTableRow[];
  selectedKey: string | null;
  showNetwork: boolean;
  sort: ProcessSort;
  actions: ProcessActions;
  onSortChange: (sort: ProcessSort) => void;
  onSelect: (row: ProcessTableRow) => void;
  onToggle: (row: ProcessTableRow) => void;
};

function HeaderCell({
  column,
  columnIndex,
  sort,
  onSortChange,
}: {
  column: Column;
  columnIndex: number;
  sort: ProcessSort;
  onSortChange: (sort: ProcessSort) => void;
}) {
  const { t } = useAppTranslation();
  const active = column.key !== null && sort.key === column.key;
  const content = (
    <>
      <span className="truncate">{t(column.labelKey)}</span>
      <span className="flex size-3 shrink-0 items-center justify-center" aria-hidden>
        {active && (sort.desc ? <ArrowDown className="size-3" /> : <ArrowUp className="size-3" />)}
      </span>
    </>
  );
  const className = cn(
    "flex min-w-0 items-center gap-1 px-2",
    column.align === "right" && "justify-end"
  );

  if (column.key === null) {
    return (
      <div role="columnheader" aria-colindex={columnIndex} className={className}>
        {content}
      </div>
    );
  }

  const key = column.key;
  return (
    <button
      type="button"
      role="columnheader"
      aria-colindex={columnIndex}
      aria-sort={active ? (sort.desc ? "descending" : "ascending") : "none"}
      onClick={() =>
        onSortChange(active ? { key, desc: !sort.desc } : { key, desc: SORT_DESC_FIRST[key] })
      }
      className={cn(
        className,
        "hover:text-foreground focus-visible:outline-foreground rounded transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2"
      )}
    >
      {content}
    </button>
  );
}

export const ProcessTable = forwardRef<ProcessTableHandle, ProcessTableProps>(function ProcessTable(
  { rows, selectedKey, showNetwork, sort, actions, onSortChange, onSelect, onToggle },
  ref
) {
  const { t } = useAppTranslation();
  const scrollRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const [activeKey, setActiveKey] = useState<string | null>(() => rows[0]?.key ?? null);
  const [gridFocused, setGridFocused] = useState(false);
  const previousRows = useRef(rows);
  const columns = columnsFor(showNetwork);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    getItemKey: (index) => rows[index]?.key ?? index,
    overscan: 12,
    // The header is part of the scrolled content; the window starts below it.
    scrollMargin: HEADER_HEIGHT,
  });

  const activeIndex = activeKey
    ? rows.findIndex((row) => row.key === activeKey)
    : rows.length > 0
      ? 0
      : -1;

  // Keep the active row valid while snapshots, filters and sorting change it.
  useEffect(() => {
    if (rows.length === 0) {
      if (activeKey !== null) setActiveKey(null);
      return;
    }
    if (activeKey && rows.some((row) => row.key === activeKey)) {
      previousRows.current = rows;
      return;
    }
    const previousIndex = previousRows.current.findIndex((row) => row.key === activeKey);
    const fallback = previousIndex >= 0 ? Math.min(previousIndex, rows.length - 1) : 0;
    setActiveKey(rows[fallback]?.key ?? null);
    previousRows.current = rows;
  }, [rows, activeKey]);

  /** Scroll so the row sits fully below the sticky header. */
  const ensureVisible = useCallback((index: number) => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const upper = index * ROW_HEIGHT;
    const lower = HEADER_HEIGHT + (index + 1) * ROW_HEIGHT - scroller.clientHeight;
    if (scroller.scrollTop > upper) scroller.scrollTop = upper;
    else if (scroller.scrollTop < lower) scroller.scrollTop = Math.max(0, lower);
  }, []);

  const activateRow = useCallback((row: ProcessTableRow) => {
    setActiveKey(row.key);
    gridRef.current?.focus();
  }, []);

  const restoreGridFocus = useCallback(() => {
    gridRef.current?.focus();
  }, []);

  const moveTo = useCallback(
    (index: number) => {
      if (rows.length === 0) return;
      const clamped = Math.max(0, Math.min(rows.length - 1, index));
      const key = rows[clamped]?.key;
      if (!key) return;
      setActiveKey(key);
      ensureVisible(clamped);
    },
    [rows, ensureVisible]
  );

  const openRowMenu = useCallback((key: string) => {
    const attempt = (tries: number) => {
      const element = document.getElementById(processRowId(key));
      if (!element) {
        if (tries < 5) requestAnimationFrame(() => attempt(tries + 1));
        return;
      }
      const rect = element.getBoundingClientRect();
      element.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: Math.min(window.innerWidth - 12, rect.left + 56),
          clientY: Math.min(window.innerHeight - 12, rect.top + rect.height / 2),
        })
      );
    };
    attempt(0);
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      focusActive: () => {
        if (activeIndex >= 0) ensureVisible(activeIndex);
        gridRef.current?.focus();
      },
      focusRow: (key: string) => {
        const index = rows.findIndex((row) => row.key === key);
        if (index < 0) {
          if (activeIndex >= 0) ensureVisible(activeIndex);
          gridRef.current?.focus();
          return;
        }
        setActiveKey(key);
        ensureVisible(index);
        gridRef.current?.focus();
      },
    }),
    [rows, activeIndex, ensureVisible]
  );

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (rows.length === 0 || activeIndex < 0) return;
    const row = rows[activeIndex];
    if (event.key === "ArrowDown") {
      moveTo(activeIndex + 1);
    } else if (event.key === "ArrowUp") {
      moveTo(activeIndex - 1);
    } else if (event.key === "Home") {
      moveTo(0);
    } else if (event.key === "End") {
      moveTo(rows.length - 1);
    } else if (event.key === "ArrowRight") {
      if (row.expandable && !row.expanded) onToggle(row);
    } else if (event.key === "ArrowLeft") {
      if (row.expandable && row.expanded) onToggle(row);
    } else if (event.key === "Enter" || event.key === " ") {
      if (row.kind === "group") onToggle(row);
      else onSelect(row);
    } else if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      if (row.kind !== "process") return;
      event.preventDefault();
      ensureVisible(activeIndex);
      openRowMenu(row.key);
      return;
    } else {
      return;
    }
    event.preventDefault();
  };

  const virtualItems = virtualizer.getVirtualItems();
  const activeMounted = activeIndex >= 0 && virtualItems.some((item) => item.index === activeIndex);

  return (
    <div
      ref={gridRef}
      role="grid"
      tabIndex={0}
      aria-rowcount={rows.length + 1}
      aria-colcount={columns.length}
      aria-label={t("taskManager.process.tableLabel")}
      aria-activedescendant={activeMounted && activeKey ? processRowId(activeKey) : undefined}
      onKeyDown={handleKeyDown}
      onFocus={(event) => {
        if (event.target === event.currentTarget) setGridFocused(true);
      }}
      onBlur={(event) => {
        if (event.target === event.currentTarget) setGridFocused(false);
      }}
      className="border-border bg-card focus-visible:outline-foreground flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border focus-visible:outline-2 focus-visible:outline-offset-2"
    >
      {/* One scroller for both axes: the sticky header keeps the columns
            aligned with the rows, and the vertical scrollbar stays at the
            viewport edge even while the table is wider than the pane. */}
      <div ref={scrollRef} role="rowgroup" className="min-h-0 flex-1 overflow-auto">
        <div className="min-w-[980px]">
          <div
            role="row"
            aria-rowindex={1}
            className={cn(
              "text-foreground bg-muted sticky top-0 z-10 grid h-8 items-center border-b text-[11px] font-medium",
              processGridColumns(showNetwork)
            )}
          >
            {columns.map((column, index) => (
              <HeaderCell
                key={column.labelKey}
                column={column}
                columnIndex={index + 1}
                sort={sort}
                onSortChange={onSortChange}
              />
            ))}
          </div>

          <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
            {virtualItems.map((item) => {
              const row = rows[item.index];
              if (!row) return null;
              return (
                <div
                  key={item.key}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    transform: `translateY(${item.start - HEADER_HEIGHT}px)`,
                  }}
                >
                  <ProcessRowView
                    row={row}
                    rowIndex={item.index}
                    active={row.key === activeKey}
                    gridFocused={gridFocused}
                    selected={row.kind === "process" && row.key === selectedKey}
                    showNetwork={showNetwork}
                    actions={actions}
                    onActivate={activateRow}
                    onSelect={onSelect}
                    onToggle={onToggle}
                    onMenuClose={restoreGridFocus}
                  />
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
});
