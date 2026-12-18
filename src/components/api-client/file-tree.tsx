import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { cn } from "@/lib/utils";

/** Per-row metadata handed to `renderItem`. */
export interface FileTreeItemMeta {
  /** Nesting level; `0` for a root item, one more per ancestor. */
  depth: number;
  /** Whether this item is currently expanded (always false without children). */
  expanded: boolean;
  /** Whether this item has children to expand into. */
  hasChildren: boolean;
  /** Toggle this item's expanded state. */
  toggle: () => void;
}

export interface FileTreeProps<T> {
  /** Root items, in render order. */
  items: T[];
  /** Stable identity for an item; also the key used for expansion and selection. */
  getKey: (item: T) => string;
  /** Nested items, in render order. Defaults to none (a flat list). */
  getChildren?: (item: T) => T[];
  /** Keys that are currently expanded. */
  expanded: ReadonlySet<string>;
  /** Called when an item's chevron/row requests a toggle. */
  onToggle: (key: string) => void;
  /** Called on Enter/Space; defaults to toggling items that have children. */
  onActivate?: (item: T, meta: FileTreeItemMeta) => void;
  /** Key of the highlighted item, if any. */
  selectedKey?: string | null;
  /** Draws one row's content; the caller owns indentation (via `meta.depth`) and chevrons. */
  renderItem: (item: T, meta: FileTreeItemMeta) => ReactNode;
  /** Prefix for treeitem element ids, used to restore focus after a context menu. */
  idPrefix?: string;
  className?: string;
  "aria-label"?: string;
}

interface FlatRow<T> {
  item: T;
  key: string;
  depth: number;
  parentKey: string | null;
  childKeys: string[];
  hasChildren: boolean;
  expanded: boolean;
}

/**
 * A presentational tree with one roving tab stop: the `treeitem` wrapper owns
 * focus, selection and keyboard navigation (arrows move/expand/collapse,
 * Enter/Space activate, Shift+F10 opens a row's context menu), while the caller
 * renders the row content through `renderItem`. It knows nothing about
 * collections or requests, so the same control can back any hierarchical list.
 */
export function FileTree<T>({
  items,
  getKey,
  getChildren,
  expanded,
  onToggle,
  onActivate,
  selectedKey,
  renderItem,
  idPrefix = "file-tree-item",
  className,
  "aria-label": ariaLabel,
}: FileTreeProps<T>): ReactNode {
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const itemRefs = useRef(new Map<string, HTMLDivElement>());

  // Flatten the visible tree once for roving focus and arrow-key navigation.
  const rows: FlatRow<T>[] = [];
  const visit = (list: T[], depth: number, parentKey: string | null) => {
    for (const item of list) {
      const key = getKey(item);
      const children = getChildren ? getChildren(item) : [];
      const hasChildren = children.length > 0;
      const isExpanded = hasChildren && expanded.has(key);
      rows.push({
        item,
        key,
        depth,
        parentKey,
        childKeys: children.map((child) => getKey(child)),
        hasChildren,
        expanded: isExpanded,
      });
      if (isExpanded) visit(children, depth + 1, key);
    }
  };
  visit(items, 0, null);
  const rowByKey = new Map(rows.map((row) => [row.key, row]));
  const rowKeys = rows.map((row) => row.key);

  // Single tab stop: remember the last focused row, else the selection, else the first.
  const rovingKey =
    focusedKey !== null && rowKeys.includes(focusedKey)
      ? focusedKey
      : selectedKey != null && rowKeys.includes(selectedKey)
        ? selectedKey
        : (rowKeys[0] ?? null);

  const focusRow = (key: string | null) => {
    if (key === null) return;
    const element = itemRefs.current.get(key);
    if (!element) return;
    element.focus();
    setFocusedKey(key);
  };

  const metaFor = (row: FlatRow<T>): FileTreeItemMeta => ({
    depth: row.depth,
    expanded: row.expanded,
    hasChildren: row.hasChildren,
    toggle: () => onToggle(row.key),
  });

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>, row: FlatRow<T>) => {
    const index = rowKeys.indexOf(row.key);
    switch (event.key) {
      case "ArrowDown": {
        event.preventDefault();
        focusRow(rowKeys[index + 1] ?? null);
        return;
      }
      case "ArrowUp": {
        event.preventDefault();
        focusRow(rowKeys[index - 1] ?? null);
        return;
      }
      case "Home": {
        event.preventDefault();
        focusRow(rowKeys[0] ?? null);
        return;
      }
      case "End": {
        event.preventDefault();
        focusRow(rowKeys[rowKeys.length - 1] ?? null);
        return;
      }
      case "ArrowRight": {
        if (!row.hasChildren) return;
        event.preventDefault();
        if (row.expanded) focusRow(row.childKeys[0] ?? null);
        else onToggle(row.key);
        return;
      }
      case "ArrowLeft": {
        event.preventDefault();
        if (row.hasChildren && row.expanded) onToggle(row.key);
        else focusRow(row.parentKey);
        return;
      }
      case "Enter":
      case " ": {
        event.preventDefault();
        if (onActivate) onActivate(row.item, metaFor(row));
        else if (row.hasChildren) onToggle(row.key);
        return;
      }
      default:
        break;
    }

    // The context menu key and Shift+F10 fire the row's own context menu event.
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      const rowElement = event.currentTarget.firstElementChild as HTMLElement | null;
      if (!rowElement) return;
      event.preventDefault();
      const rect = rowElement.getBoundingClientRect();
      rowElement.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: rect.left + Math.min(24, rect.width / 2),
          clientY: rect.bottom,
        })
      );
    }
  };

  const renderLevel = (list: T[]): ReactNode =>
    list.map((item) => {
      const key = getKey(item);
      const row = rowByKey.get(key);
      if (!row) return null;
      const children = getChildren ? getChildren(item) : [];
      return (
        <li key={key} role="none" className="flex flex-col">
          <div
            id={`${idPrefix}-${key}`}
            ref={(node) => {
              if (node) itemRefs.current.set(key, node);
              else itemRefs.current.delete(key);
            }}
            role="treeitem"
            aria-level={row.depth + 1}
            aria-expanded={row.hasChildren ? row.expanded : undefined}
            aria-selected={selectedKey === key}
            tabIndex={rovingKey === key ? 0 : -1}
            onFocus={() => setFocusedKey(key)}
            onMouseDown={(event) => {
              if (event.button === 0) event.currentTarget.focus();
            }}
            onKeyDown={(event) => onKeyDown(event, row)}
            className="focus-visible:outline-foreground rounded outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid"
          >
            {renderItem(item, metaFor(row))}
          </div>
          {row.expanded ? (
            <ul role="group" className="flex flex-col">
              {renderLevel(children)}
            </ul>
          ) : null}
        </li>
      );
    });

  return (
    <ul role="tree" aria-label={ariaLabel} className={cn("flex flex-col", className)}>
      {renderLevel(items)}
    </ul>
  );
}

export default FileTree;
