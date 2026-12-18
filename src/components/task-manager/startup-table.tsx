import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { ArrowDown, ArrowUp, MoreHorizontal } from "lucide-react";
import { useAppTranslation } from "@/hooks/use-app-translation";
import type { StartupItem } from "@/commands";
import type { StartupSort } from "@/lib/task-manager/startup-rows";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { StartupContextMenu, startupMenuEntries } from "./startup-context-menu";
import { StartupIcon } from "./startup-icon";
import { StartupStatus } from "./startup-status";

/** Shared by the header and every row; gaps and padding are part of the grid. */
const STARTUP_GRID =
  "grid-cols-[minmax(220px,1.5fr)_minmax(120px,1fr)_130px_180px_minmax(240px,2fr)]";
const STARTUP_MIN_WIDTH = "min-w-[946px]";

function startupNameId(id: string): string {
  return `startup-name-${encodeURIComponent(id)}`;
}

export function StartupTable({
  items,
  pending,
  unconfirmed,
  sort,
  desc,
  onSort,
  onToggle,
}: {
  items: StartupItem[];
  pending: ReadonlySet<string>;
  unconfirmed: ReadonlySet<string>;
  sort: StartupSort;
  desc: boolean;
  onSort: (sort: StartupSort) => void;
  onToggle: (item: StartupItem, enabled: boolean) => void;
}) {
  const { t } = useAppTranslation();
  const [activeId, setActiveId] = useState<string | null>(() => items[0]?.id ?? null);
  const rowRefs = useRef(new Map<string, HTMLDivElement>());
  const moreRefs = useRef(new Map<string, HTMLButtonElement>());
  const previousIds = useRef(items.map((item) => item.id));

  useEffect(() => {
    const ids = items.map((item) => item.id);
    if (ids.length === 0) {
      if (activeId !== null) setActiveId(null);
      previousIds.current = ids;
      return;
    }
    if (activeId && ids.includes(activeId)) {
      previousIds.current = ids;
      return;
    }
    const previousIndex = previousIds.current.indexOf(activeId ?? "");
    const fallback = previousIndex >= 0 ? Math.min(previousIndex, ids.length - 1) : 0;
    setActiveId(ids[fallback] ?? null);
    previousIds.current = ids;
  }, [items, activeId]);

  const columns: { key: StartupSort; label: string }[] = [
    { key: "name", label: t("taskManager.startup.column.name") },
    { key: "publisher", label: t("taskManager.startup.column.publisher") },
    { key: "enabled", label: t("taskManager.startup.column.status") },
    { key: "location", label: t("taskManager.startup.column.location") },
    { key: "command", label: t("taskManager.startup.column.command") },
  ];

  const focusRow = (index: number) => {
    const clamped = Math.max(0, Math.min(items.length - 1, index));
    const item = items[clamped];
    if (!item) return;
    setActiveId(item.id);
    rowRefs.current.get(item.id)?.focus();
  };

  const openMenu = (id: string) => {
    const button = moreRefs.current.get(id);
    if (!button) return;
    setActiveId(id);
    button.focus();
    button.click();
  };

  const handleRowKeyDown = (
    event: KeyboardEvent<HTMLDivElement>,
    item: StartupItem,
    index: number
  ) => {
    if (event.key === "ArrowDown") {
      focusRow(index + 1);
    } else if (event.key === "ArrowUp") {
      focusRow(index - 1);
    } else if (event.key === "Home") {
      focusRow(0);
    } else if (event.key === "End") {
      focusRow(items.length - 1);
    } else if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      openMenu(item.id);
    } else {
      return;
    }
    event.preventDefault();
  };

  return (
    <div
      role="grid"
      aria-rowcount={items.length + 1}
      aria-colcount={5}
      aria-label={t("taskManager.startup.column.name")}
      className="border-border bg-card min-h-0 flex-1 overflow-auto rounded-xl border"
    >
      <div className={STARTUP_MIN_WIDTH}>
        <div
          role="row"
          aria-rowindex={1}
          className={cn(
            "bg-muted text-foreground sticky top-0 z-10 grid items-center gap-2 border-b px-3 py-2 text-xs font-medium",
            STARTUP_GRID
          )}
        >
          {columns.map((column, index) => {
            const active = sort === column.key;
            return (
              <button
                key={column.key}
                type="button"
                role="columnheader"
                aria-colindex={index + 1}
                aria-sort={active ? (desc ? "descending" : "ascending") : "none"}
                className="focus-visible:outline-foreground flex min-w-0 items-center gap-1 rounded text-left transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2"
                onClick={() => onSort(column.key)}
              >
                <span className="truncate">{column.label}</span>
                <span className="flex size-3 shrink-0 items-center justify-center" aria-hidden>
                  {active &&
                    (desc ? <ArrowDown className="size-3" /> : <ArrowUp className="size-3" />)}
                </span>
              </button>
            );
          })}
        </div>
        {items.map((item, index) => {
          const nameId = startupNameId(item.id);
          const entries = startupMenuEntries({
            item,
            pending: pending.has(item.id),
            onToggle: (enabled) => onToggle(item, enabled),
            t,
          });
          return (
            <StartupContextMenu
              key={item.id}
              item={item}
              pending={pending.has(item.id)}
              onToggle={(enabled) => onToggle(item, enabled)}
            >
              <div
                ref={(element) => {
                  if (element) rowRefs.current.set(item.id, element);
                  else rowRefs.current.delete(item.id);
                }}
                role="row"
                aria-rowindex={index + 2}
                tabIndex={activeId === item.id ? 0 : -1}
                onFocus={() => setActiveId(item.id)}
                onContextMenu={() => setActiveId(item.id)}
                onKeyDown={(event) => handleRowKeyDown(event, item, index)}
                className={cn(
                  "border-border/60 group hover:bg-muted/40 focus-visible:outline-foreground grid items-center gap-2 border-b px-3 py-2 text-xs focus-visible:outline-2 focus-visible:-outline-offset-2",
                  STARTUP_GRID
                )}
              >
                <div role="gridcell" aria-colindex={1} className="flex min-w-0 items-center gap-2">
                  <StartupIcon item={item} />
                  <span id={nameId} className="min-w-0 truncate" title={item.name}>
                    {item.name}
                  </span>
                  {!item.exists && (
                    <span className="text-foreground shrink-0">
                      ({t("taskManager.startup.status.missing")})
                    </span>
                  )}
                  <span className="ml-auto flex size-6 shrink-0 items-center justify-center">
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          ref={(element) => {
                            if (element) moreRefs.current.set(item.id, element);
                            else moreRefs.current.delete(item.id);
                          }}
                          variant="ghost"
                          size="icon-xs"
                          tabIndex={activeId === item.id ? 0 : -1}
                          aria-label={t("taskManager.startup.menu.more", { name: item.name })}
                          title={t("taskManager.startup.menu.more", { name: item.name })}
                          className={cn(
                            "transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 hover:opacity-100 focus-visible:opacity-100",
                            activeId === item.id ? "opacity-100" : "opacity-0"
                          )}
                        >
                          <MoreHorizontal />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-52">
                        {entries.map((entry) => {
                          const Icon = entry.icon;
                          return (
                            <DropdownMenuItem
                              key={entry.id}
                              disabled={entry.disabled}
                              onSelect={entry.onSelect}
                            >
                              <Icon />
                              {entry.label}
                            </DropdownMenuItem>
                          );
                        })}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </span>
                </div>
                <span
                  role="gridcell"
                  aria-colindex={2}
                  className="text-muted-foreground truncate"
                  title={item.publisher ?? undefined}
                >
                  {item.publisher ?? "—"}
                </span>
                <div role="gridcell" aria-colindex={3} className="min-w-0">
                  <StartupStatus
                    item={item}
                    nameId={nameId}
                    pending={pending.has(item.id)}
                    unconfirmed={unconfirmed.has(item.id)}
                    onChange={(enabled) => onToggle(item, enabled)}
                  />
                </div>
                <span
                  role="gridcell"
                  aria-colindex={4}
                  className="truncate"
                  title={t(`taskManager.startup.location.${item.location}`)}
                >
                  {t(`taskManager.startup.location.${item.location}`)}
                </span>
                <span
                  role="gridcell"
                  aria-colindex={5}
                  className="text-muted-foreground truncate font-mono"
                  title={item.command}
                >
                  {item.command || "—"}
                </span>
              </div>
            </StartupContextMenu>
          );
        })}
      </div>
    </div>
  );
}
