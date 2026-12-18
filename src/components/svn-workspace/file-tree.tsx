import { forwardRef, Fragment, useId, useImperativeHandle, useEffect, useRef } from "react";
import type {
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  ReactNode,
} from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Check, ChevronRight, File as FileIcon, Folder, FolderOpen, Minus } from "lucide-react";
import type { SvnStatus } from "@/lib/svn-core/types";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import { cn } from "@/lib/utils";
import { StatusBadge } from "./status-badge";

/**
 * One visible line of the changes list: a file, or the directory node that
 * groups files. A directory's `targets` are every descendant file path, which
 * is what makes its tri-state checkbox and the "select a whole directory"
 * action cascade over the subtree.
 */
export interface ChangeTreeRow {
  kind: "dir" | "file";
  path: string;
  label: string;
  depth: number;
  entry?: SvnStatus;
  targets: string[];
}

export interface FileTreeHandle {
  scrollToIndex: (index: number) => void;
}

/** The subset of pointer modifiers the tree passes to its selection callbacks. */
export interface TreeInteractionEvent {
  metaKey?: boolean;
  ctrlKey?: boolean;
  shiftKey?: boolean;
}

export interface FileTreeProps {
  rows: ChangeTreeRow[];
  selectedPaths: Set<string>;
  activePath: string | null;
  collapsedPaths: Set<string>;
  /** Changing this scrolls the list back to the top (filter / search / workspace). */
  resetKey?: string;
  ariaLabel?: string;
  rowHeight?: number;
  /** Per-file hover actions (diff, blame, …) supplied by the page. */
  renderActions?: (entry: SvnStatus, rowIndex: number) => ReactNode;
  /** Right-click menu content for a row, rendered inside Radix's ContextMenu. */
  renderContextMenu?: (row: ChangeTreeRow, rowIndex: number) => ReactNode;
  onToggleCollapse: (path: string) => void;
  onToggleSelect: (row: ChangeTreeRow, rowIndex: number, event: TreeInteractionEvent) => void;
  onActivate: (row: ChangeTreeRow, rowIndex: number, event: TreeInteractionEvent) => void;
  onActiveChange?: (row: ChangeTreeRow, rowIndex: number) => void;
  onRowContextMenu?: (row: ChangeTreeRow, rowIndex: number, event: ReactMouseEvent) => void;
}

/**
 * The changes list. Only the rows near the viewport are mounted
 * (`@tanstack/react-virtual`), so a working copy with tens of thousands of
 * entries stays responsive; the rest is one spacer of the measured height.
 *
 * Each row is positioned absolutely at its virtual offset (`item.start`) and
 * sized at `item.size` — never `h-full`, which would stretch one row to the
 * whole spacer's height. Keyboard navigation belongs to the tree container
 * (roving `aria-activedescendant`); child buttons keep their own Space/Enter.
 */
export const FileTree = forwardRef<FileTreeHandle, FileTreeProps>(function FileTree(
  {
    rows,
    selectedPaths,
    activePath,
    collapsedPaths,
    resetKey,
    ariaLabel,
    rowHeight = 26,
    renderActions,
    renderContextMenu,
    onToggleCollapse,
    onToggleSelect,
    onActivate,
    onActiveChange,
    onRowContextMenu,
  },
  ref
) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const treeId = useId().replace(/:/g, "");
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeight,
    getItemKey: (index) => rows[index]?.path ?? index,
    overscan: 10,
  });

  useImperativeHandle(
    ref,
    () => ({
      scrollToIndex: (index: number) => virtualizer.scrollToIndex(index, { align: "auto" }),
    }),
    [virtualizer]
  );

  useEffect(() => {
    if (resetKey === undefined) return;
    scrollRef.current?.scrollTo({ top: 0 });
  }, [resetKey]);

  const activeIndex = activePath ? rows.findIndex((row) => row.path === activePath) : -1;

  // Keep the keyboard cursor in view when it moves past the visible window.
  useEffect(() => {
    if (activeIndex < 0) return;
    virtualizer.scrollToIndex(activeIndex, { align: "auto" });
  }, [activeIndex, rows, virtualizer]);

  const rowElementId = (path: string) => `${treeId}-row-${encodeURIComponent(path)}`;

  const moveActive = (index: number) => {
    const row = rows[index];
    if (!row) return;
    onActiveChange?.(row, index);
    virtualizer.scrollToIndex(index, { align: "auto" });
  };

  const openActiveContextMenu = (index: number) => {
    if (!renderContextMenu || index < 0) return;
    const row = rows[index];
    if (!row) return;
    const element = document.getElementById(rowElementId(row.path));
    if (!element) return;
    const rect = element.getBoundingClientRect();
    element.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        button: 2,
        clientX: Math.round(rect.left + Math.min(rect.width / 2, 160)),
        clientY: Math.round(rect.top + rect.height / 2),
      })
    );
  };

  const onTreeKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    // Only handle keys that belong to the tree itself. A key pressed on a row
    // checkbox or action button bubbles here and must keep its native meaning.
    if (event.target !== event.currentTarget) return;
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (rows.length === 0) return;

    const current = activePath ? rows.findIndex((row) => row.path === activePath) : -1;

    if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) {
      if (renderContextMenu) {
        event.preventDefault();
        openActiveContextMenu(current);
      }
      return;
    }

    switch (event.key) {
      case "ArrowDown":
        moveActive(Math.min(rows.length - 1, current + 1));
        break;
      case "ArrowUp":
        moveActive(current <= 0 ? 0 : current - 1);
        break;
      case "Home":
        moveActive(0);
        break;
      case "End":
        moveActive(rows.length - 1);
        break;
      case "ArrowRight": {
        const row = current >= 0 ? rows[current] : null;
        if (row?.kind !== "dir") return;
        if (collapsedPaths.has(row.path)) {
          onToggleCollapse(row.path);
        } else if (current + 1 < rows.length && rows[current + 1].depth > row.depth) {
          moveActive(current + 1);
        }
        break;
      }
      case "ArrowLeft": {
        const row = current >= 0 ? rows[current] : null;
        if (!row) return;
        if (row.kind === "dir" && !collapsedPaths.has(row.path)) {
          onToggleCollapse(row.path);
          break;
        }
        let parentIndex = -1;
        for (let index = current - 1; index >= 0; index -= 1) {
          if (rows[index].depth < row.depth) {
            parentIndex = index;
            break;
          }
        }
        if (parentIndex >= 0) moveActive(parentIndex);
        break;
      }
      case "Enter": {
        const row = current >= 0 ? rows[current] : null;
        if (!row) return;
        if (row.kind === "dir") onToggleCollapse(row.path);
        else onActivate(row, current, {});
        break;
      }
      case " ": {
        const row = current >= 0 ? rows[current] : null;
        if (!row) return;
        onToggleSelect(row, current, { shiftKey: false });
        break;
      }
      default:
        return;
    }
    event.preventDefault();
  };

  const items = virtualizer.getVirtualItems();
  const total = virtualizer.getTotalSize();

  return (
    <div
      ref={scrollRef}
      role="tree"
      aria-label={ariaLabel}
      aria-activedescendant={activeIndex >= 0 ? rowElementId(rows[activeIndex].path) : undefined}
      tabIndex={0}
      onKeyDown={onTreeKeyDown}
      onContextMenuCapture={(event) => {
        if (!onRowContextMenu) return;
        const target = event.target instanceof Element ? event.target : null;
        const item = target?.closest<HTMLElement>('[role="treeitem"][data-row-index]');
        if (!item) return;
        const index = Number(item.dataset.rowIndex);
        const row = rows[index];
        if (row) onRowContextMenu(row, index, event);
      }}
      className="focus-visible:outline-foreground relative flex-1 overflow-auto outline-none focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-solid"
    >
      <div style={{ height: total, position: "relative" }}>
        {items.map((item) => {
          const row = rows[item.index];
          if (!row) return null;
          const isDir = row.kind === "dir";
          const selectedInSubtree = row.targets.reduce(
            (count, path) => count + (selectedPaths.has(path) ? 1 : 0),
            0
          );
          const checked = isDir
            ? row.targets.length > 0 && selectedInSubtree === row.targets.length
            : selectedPaths.has(row.path);
          const partial = isDir && selectedInSubtree > 0 && !checked;
          const collapsed = collapsedPaths.has(row.path);
          const active = activePath === row.path;
          const entry = row.entry;

          const rowNode = (
            <div
              id={rowElementId(row.path)}
              data-row-index={item.index}
              role="treeitem"
              aria-selected={active}
              aria-expanded={isDir ? !collapsed : undefined}
              aria-checked={partial ? "mixed" : checked}
              aria-level={row.depth + 1}
              className={cn(
                "group/row border-border/50 absolute top-0 left-0 flex w-full items-center gap-1.5 border-b px-2 text-xs",
                active
                  ? "bg-accent text-accent-foreground before:bg-primary before:absolute before:inset-y-0 before:left-0 before:w-0.5"
                  : "hover:bg-muted/50"
              )}
              style={{
                height: item.size,
                transform: `translateY(${item.start}px)`,
                paddingLeft: 8 + row.depth * 14,
              }}
              onClick={(event) => {
                if (isDir) {
                  onActiveChange?.(row, item.index);
                  onToggleCollapse(row.path);
                } else {
                  onActivate(row, item.index, event);
                }
              }}
            >
              {isDir ? (
                <ChevronRight
                  className={cn(
                    "text-muted-foreground size-3.5 shrink-0 transition-transform",
                    !collapsed && "rotate-90"
                  )}
                />
              ) : (
                <span className="size-3.5 shrink-0" />
              )}
              <button
                type="button"
                role="checkbox"
                aria-checked={partial ? "mixed" : checked}
                aria-label={row.path}
                onClick={(event) => {
                  event.stopPropagation();
                  onToggleSelect(row, item.index, event);
                }}
                className={cn(
                  "grid size-4 shrink-0 place-items-center rounded-[4px] border transition-colors",
                  checked || partial
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-muted-foreground/40 hover:border-muted-foreground text-transparent"
                )}
              >
                {partial ? <Minus className="size-3" /> : <Check className="size-3" />}
              </button>
              {isDir ? (
                collapsed ? (
                  <Folder className="text-muted-foreground size-3.5 shrink-0" />
                ) : (
                  <FolderOpen className="text-muted-foreground size-3.5 shrink-0" />
                )
              ) : (
                <FileIcon className="text-muted-foreground size-3.5 shrink-0" />
              )}
              <span className="min-w-0 flex-1 truncate font-mono" title={row.path}>
                {row.label}
              </span>
              {entry ? <StatusBadge code={entry.statusCode} /> : null}
              {isDir ? (
                <span className="text-muted-foreground text-[10px] tabular-nums">
                  {row.targets.length}
                </span>
              ) : null}
              {entry && renderActions ? (
                <span className="flex items-center gap-0.5 opacity-0 transition-opacity group-hover/row:opacity-100 focus-within:opacity-100">
                  {renderActions(entry, item.index)}
                </span>
              ) : null}
            </div>
          );

          const menuContent = renderContextMenu ? renderContextMenu(row, item.index) : null;
          if (menuContent === null || menuContent === undefined || menuContent === false) {
            return <Fragment key={item.key}>{rowNode}</Fragment>;
          }
          return (
            <ContextMenu key={item.key}>
              <ContextMenuTrigger asChild>{rowNode}</ContextMenuTrigger>
              <ContextMenuContent
                className="w-60"
                onCloseAutoFocus={(event) => {
                  event.preventDefault();
                  scrollRef.current?.focus();
                }}
              >
                {menuContent}
              </ContextMenuContent>
            </ContextMenu>
          );
        })}
      </div>
    </div>
  );
});
