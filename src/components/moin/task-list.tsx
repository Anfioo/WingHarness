// Adapted from moin (MIT), https://github.com/exxvius/moin at 79e7587.
// See `src-tauri/moin-core/UPSTREAM.md` for the porting record.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { MoinCategory, MoinTask, MoinTaskProgress } from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";
import { TaskContextMenu, type TaskActionHandlers } from "./task-context-menu";
import { ROW_GRID, SelectionCheckbox, TaskRow } from "./task-row";

/**
 * Virtualised download list.
 *
 * The list has no scroller of its own: it takes whatever height its rows need
 * and lets the app shell's `<main>` scroll, so a long queue or several expanded
 * rows still show a single scrollbar for the whole page. The virtualizer is
 * bound to that ancestor instead, offset by `scrollMargin` — the distance from
 * the top of the scroll content to the first row.
 *
 * Rows are absolutely positioned and measured individually (`measureElement`),
 * so an expanded row simply grows and the rows below shift: the estimate below
 * is only the first-paint guess, never a fixed height. Column visibility is
 * driven by the list's own container width, not the window.
 */
export interface TaskListProps {
  tasks: MoinTask[];
  progress: Record<string, MoinTaskProgress>;
  categories: MoinCategory[];
  selected: Set<string>;
  expanded: Set<string>;
  allSelected: boolean;
  someSelected: boolean;
  onToggleSelect: (id: string) => void;
  onToggleSelectAll: () => void;
  onToggleExpand: (id: string) => void;
  handlers: TaskActionHandlers;
  /**
   * Task whose disclosure button should receive focus after a deletion. An
   * empty string asks for the list container itself; `null` means no pending
   * focus move.
   */
  focusTargetId?: string | null;
  onFocusHandled?: () => void;
}

const ESTIMATED_ROW_HEIGHT = 60;

/** Nearest ancestor that scrolls vertically, or `null` when nothing does. */
function findScrollParent(start: HTMLElement | null): HTMLElement | null {
  for (let node = start?.parentElement ?? null; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if (overflowY === "auto" || overflowY === "scroll") return node;
  }
  return null;
}

export function TaskList({
  tasks,
  progress,
  categories,
  selected,
  expanded,
  allSelected,
  someSelected,
  onToggleSelect,
  onToggleSelectAll,
  onToggleExpand,
  handlers,
  focusTargetId = null,
  onFocusHandled,
}: TaskListProps) {
  const { t } = useAppTranslation();
  const listRef = useRef<HTMLDivElement>(null);
  const rowsRef = useRef<HTMLDivElement>(null);
  const [scrollElement, setScrollElement] = useState<HTMLElement | null>(null);
  const [scrollMargin, setScrollMargin] = useState(0);

  const categoryById = useMemo(
    () => new Map(categories.map((category) => [category.id, category])),
    [categories]
  );

  // The shell owns the page scroller, so it is discovered rather than passed
  // down: this component stays correct wherever it is mounted.
  useLayoutEffect(() => {
    setScrollElement(findScrollParent(rowsRef.current));
  }, []);

  // The toolbar and the banners above the list can wrap or appear, which moves
  // the first row; re-measure after every render and keep a stable value from
  // re-rendering forever.
  useLayoutEffect(() => {
    const element = rowsRef.current;
    if (!element || !scrollElement) return;
    const measure = () => {
      const next =
        element.getBoundingClientRect().top -
        scrollElement.getBoundingClientRect().top +
        scrollElement.scrollTop;
      setScrollMargin((current) => (Math.abs(current - next) < 0.5 ? current : next));
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  });

  // Move focus to the neighbour of a deleted row, or to the list container when
  // the list is empty. Runs after the task snapshot has been pruned.
  useEffect(() => {
    if (focusTargetId === null) return;
    const rows = rowsRef.current;
    if (focusTargetId && rows) {
      const target = rows.querySelector<HTMLElement>(
        `[data-moin-expand="${CSS.escape(focusTargetId)}"]`
      );
      if (target) {
        target.focus();
        onFocusHandled?.();
        return;
      }
    }
    listRef.current?.focus();
    onFocusHandled?.();
  }, [focusTargetId, tasks, onFocusHandled]);

  const virtualizer = useVirtualizer({
    count: tasks.length,
    getScrollElement: () => scrollElement,
    estimateSize: () => ESTIMATED_ROW_HEIGHT,
    getItemKey: (index) => tasks[index]?.id ?? index,
    overscan: 8,
    scrollMargin,
  });

  const items = virtualizer.getVirtualItems();

  return (
    <div
      ref={listRef}
      tabIndex={-1}
      role="region"
      aria-label={t("moin.task.listLabel")}
      className="focus-visible:outline-foreground @container overflow-hidden rounded-lg border focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-2"
    >
      <div
        className={cn(
          ROW_GRID,
          "bg-muted/50 text-foreground border-b px-3 py-2 text-xs font-medium"
        )}
      >
        <SelectionCheckbox
          checked={allSelected}
          indeterminate={someSelected && !allSelected}
          onCheckedChange={() => onToggleSelectAll()}
          label={t("moin.common.selectAll")}
        />
        <span className="min-w-0 truncate">{t("moin.task.filename")}</span>
        <span className="hidden @min-[40rem]:block">{t("moin.task.status")}</span>
        <span className="hidden text-right @min-[40rem]:block">{t("moin.task.progress")}</span>
        <span className="hidden text-right @min-[60rem]:block">{t("moin.task.size")}</span>
        <span className="hidden text-right @min-[40rem]:block">{t("moin.task.speed")}</span>
        <span className="hidden text-right @min-[60rem]:block">{t("moin.task.eta")}</span>
        <span className="hidden text-right @min-[60rem]:block">{t("moin.task.addedAt")}</span>
        <span aria-hidden />
      </div>

      <div ref={rowsRef} className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
        {items.map((virtualRow) => {
          const task = tasks[virtualRow.index];
          if (!task) return null;
          return (
            <div
              key={task.id}
              data-index={virtualRow.index}
              ref={virtualizer.measureElement}
              className="absolute top-0 left-0 w-full"
              style={{ transform: `translateY(${virtualRow.start - scrollMargin}px)` }}
            >
              <TaskContextMenu task={task} categories={categories} handlers={handlers}>
                <TaskRow
                  task={task}
                  progress={progress[task.id]}
                  category={task.category ? categoryById.get(task.category) : undefined}
                  categories={categories}
                  selected={selected.has(task.id)}
                  expanded={expanded.has(task.id)}
                  onToggleSelect={onToggleSelect}
                  onToggleExpand={onToggleExpand}
                  handlers={handlers}
                />
              </TaskContextMenu>
            </div>
          );
        })}
      </div>
    </div>
  );
}
