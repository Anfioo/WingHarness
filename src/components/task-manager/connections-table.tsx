// The connections table: one row per endpoint, sorted by a column header and
// carrying the per-row context menu and More button.

import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { ArrowDown, ArrowUp, MoreHorizontal, ShieldAlert, Star } from "lucide-react";
import type { Connection, ProcessRow } from "@/commands";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { connectionEndpoint, connectionKey } from "@/hooks/use-task-manager-connections";
import type { ConnectionRow } from "@/lib/task-manager/connection-rows";
import { processLabel } from "@/lib/task-manager/process-identity";
import { cn } from "@/lib/utils";
import { ConnectionsContextMenu, connectionMenuEntries } from "./connections-context-menu";
import { ConnectionsStatus } from "./connections-status";
import { ProcessIcon } from "./process-icon";

export type ConnectionSortKey = "process" | "protocol" | "local" | "remote" | "state" | "pid";

type ConnectionSort = { key: ConnectionSortKey; desc: boolean };

const DEFAULT_SORT: ConnectionSort = { key: "local", desc: false };

const GRID =
  "grid-cols-[minmax(180px,1.4fr)_86px_minmax(150px,1.1fr)_minmax(150px,1.1fr)_110px_76px]";

export type ConnectionsTableHandle = {
  focusActive: () => void;
  focusRow: (key: string) => void;
};

function sortValue(
  connection: Connection,
  key: ConnectionSortKey,
  processes: ReadonlyMap<number, ProcessRow>
): string | number {
  const process = processes.get(connection.pid);
  switch (key) {
    case "process":
      return (process ? processLabel(process) : "").toLocaleLowerCase();
    case "protocol":
      return `${connection.protocol}${connection.ipv6 ? 6 : 4}`;
    case "local":
      return connection.localPort;
    case "remote":
      return connection.remotePort ?? -1;
    case "state":
      return connection.state ?? "";
    case "pid":
      return connection.pid;
  }
}

/** Splits `address:port` (or `[v6]:port`) so the address can shrink, not the port. */
function splitLocal(
  connection: ConnectionRow,
  placeholder: boolean
): { address: string; port: string; full: string } {
  const full = placeholder
    ? `*:${connection.localPort}`
    : connectionEndpoint(connection.localAddress, connection.localPort, connection.ipv6);
  const colon = full.lastIndexOf(":");
  if (colon <= 0) return { address: full, port: "", full };
  return { address: full.slice(0, colon), port: full.slice(colon), full };
}

export const ConnectionsTable = forwardRef<
  ConnectionsTableHandle,
  {
    rows: ConnectionRow[];
    processes: ReadonlyMap<number, ProcessRow>;
    serviceReady: boolean;
    pinnedPorts: ReadonlySet<number>;
    onTogglePin: (port: number) => void;
    onReveal: (connection: Connection) => void;
    onKill: (connection: Connection, process: ProcessRow) => void;
    onClose: (connection: Connection) => void;
  }
>(function ConnectionsTable(
  { rows, processes, serviceReady, pinnedPorts, onTogglePin, onReveal, onKill, onClose },
  ref
) {
  const { t } = useAppTranslation();
  const [sort, setSort] = useState<ConnectionSort>(DEFAULT_SORT);
  const [activeKey, setActiveKey] = useState<string | null>(() =>
    rows[0] ? connectionKey(rows[0]) : null
  );
  const rowRefs = useRef(new Map<string, HTMLDivElement>());
  const moreRefs = useRef(new Map<string, HTMLButtonElement>());
  const previousKeys = useRef(rows.map((row) => connectionKey(row)));

  const sorted = useMemo(() => {
    const direction = sort.desc ? -1 : 1;
    return [...rows].sort((left, right) => {
      const a = sortValue(left, sort.key, processes);
      const b = sortValue(right, sort.key, processes);
      if (typeof a === "number" && typeof b === "number") return (a - b) * direction;
      return String(a).localeCompare(String(b), undefined, { numeric: true }) * direction;
    });
  }, [rows, processes, sort]);

  const keys = useMemo(() => sorted.map((row) => connectionKey(row)), [sorted]);

  useEffect(() => {
    if (keys.length === 0) {
      if (activeKey !== null) setActiveKey(null);
      previousKeys.current = keys;
      return;
    }
    if (activeKey && keys.includes(activeKey)) {
      previousKeys.current = keys;
      return;
    }
    const previousIndex = previousKeys.current.indexOf(activeKey ?? "");
    const fallback = previousIndex >= 0 ? Math.min(previousIndex, keys.length - 1) : 0;
    setActiveKey(keys[fallback] ?? null);
    previousKeys.current = keys;
  }, [keys, activeKey]);

  const columns: { key: ConnectionSortKey; label: string; align?: "end" }[] = [
    { key: "process", label: t("taskManager.connections.column.process") },
    { key: "protocol", label: t("taskManager.connections.column.protocol") },
    { key: "local", label: t("taskManager.connections.column.local") },
    { key: "remote", label: t("taskManager.connections.column.remote") },
    { key: "state", label: t("taskManager.connections.column.state") },
    { key: "pid", label: t("taskManager.connections.column.pid"), align: "end" },
  ];

  const toggleSort = (key: ConnectionSortKey) => {
    setSort((current) =>
      current.key === key ? { key, desc: !current.desc } : { key, desc: false }
    );
  };

  const focusRow = (key: string) => {
    setActiveKey(key);
    requestAnimationFrame(() => {
      const element = rowRefs.current.get(key);
      if (!element) return;
      element.focus();
      element.scrollIntoView({ block: "nearest" });
    });
  };

  useImperativeHandle(ref, () => ({
    focusActive: () => {
      const key = activeKey && keys.includes(activeKey) ? activeKey : keys[0];
      if (key) focusRow(key);
    },
    focusRow,
  }));

  const moveTo = (index: number) => {
    if (sorted.length === 0) return;
    const clamped = Math.max(0, Math.min(sorted.length - 1, index));
    const connection = sorted[clamped];
    if (!connection) return;
    const key = connectionKey(connection);
    setActiveKey(key);
    rowRefs.current.get(key)?.focus();
  };

  const openMenu = (key: string) => {
    const button = moreRefs.current.get(key);
    if (!button) return;
    setActiveKey(key);
    button.focus();
    button.click();
  };

  const handleRowKeyDown = (event: KeyboardEvent<HTMLDivElement>, key: string, index: number) => {
    if (event.key === "ArrowDown") {
      moveTo(index + 1);
    } else if (event.key === "ArrowUp") {
      moveTo(index - 1);
    } else if (event.key === "Home") {
      moveTo(0);
    } else if (event.key === "End") {
      moveTo(sorted.length - 1);
    } else if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      openMenu(key);
    } else {
      return;
    }
    event.preventDefault();
  };

  return (
    <div
      role="grid"
      aria-rowcount={sorted.length + 1}
      aria-label={t("taskManager.connections.title")}
      className="border-border bg-card min-h-0 flex-1 overflow-auto rounded-xl border"
    >
      <div className="min-w-[860px]">
        <div
          role="row"
          aria-rowindex={1}
          className={cn(
            "bg-muted text-foreground sticky top-0 z-10 grid items-center gap-2 border-b px-3 py-2 text-xs font-medium",
            GRID
          )}
        >
          {columns.map((column, index) => {
            const active = sort.key === column.key;
            return (
              <button
                key={column.key}
                type="button"
                role="columnheader"
                aria-colindex={index + 1}
                aria-sort={active ? (sort.desc ? "descending" : "ascending") : "none"}
                onClick={() => toggleSort(column.key)}
                className={cn(
                  "focus-visible:outline-foreground flex min-w-0 items-center gap-1 rounded text-left transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2",
                  column.align === "end" && "justify-end"
                )}
              >
                <span className="truncate">{column.label}</span>
                <span className="flex size-3 shrink-0 items-center justify-center" aria-hidden>
                  {active &&
                    (sort.desc ? <ArrowDown className="size-3" /> : <ArrowUp className="size-3" />)}
                </span>
              </button>
            );
          })}
        </div>

        {sorted.map((connection, index) => {
          const key = connectionKey(connection);
          const placeholder = connection.placeholder === true;
          const process = placeholder ? undefined : processes.get(connection.pid);
          const local = splitLocal(connection, placeholder);
          const remote =
            placeholder || connection.remoteAddress === null
              ? "—"
              : connectionEndpoint(
                  connection.remoteAddress,
                  connection.remotePort,
                  connection.ipv6
                );
          const pinned = pinnedPorts.has(connection.localPort);
          const active = activeKey === key;
          const rowLabel = placeholder
            ? t("taskManager.connections.menu.port", { port: connection.localPort })
            : process
              ? processLabel(process)
              : `PID ${connection.pid}`;
          const entries = connectionMenuEntries({
            connection,
            process,
            serviceReady,
            pinned,
            onTogglePin,
            onReveal,
            onKill,
            onClose,
            t,
          });
          return (
            <ConnectionsContextMenu
              key={key}
              connection={connection}
              process={process}
              serviceReady={serviceReady}
              pinned={pinned}
              onTogglePin={onTogglePin}
              onReveal={onReveal}
              onKill={onKill}
              onClose={onClose}
            >
              <div
                ref={(element) => {
                  if (element) rowRefs.current.set(key, element);
                  else rowRefs.current.delete(key);
                }}
                role="row"
                aria-rowindex={index + 2}
                tabIndex={active ? 0 : -1}
                onFocus={() => setActiveKey(key)}
                onContextMenu={() => setActiveKey(key)}
                onKeyDown={(event) => handleRowKeyDown(event, key, index)}
                className={cn(
                  "border-border/60 group hover:bg-muted/40 focus-visible:outline-foreground grid items-center gap-2 border-b px-3 py-1.5 text-xs focus-visible:outline-2 focus-visible:-outline-offset-2",
                  GRID
                )}
              >
                <div role="gridcell" aria-colindex={1} className="flex min-w-0 items-center gap-2">
                  {process ? (
                    <ProcessIcon process={process} size={16} />
                  ) : (
                    <span className="bg-muted size-4 shrink-0 rounded" aria-hidden />
                  )}
                  <span
                    className={cn("min-w-0 truncate", placeholder && "text-muted-foreground")}
                    title={process ? processLabel(process) : undefined}
                  >
                    {placeholder ? "—" : process ? processLabel(process) : `PID ${connection.pid}`}
                  </span>
                  <span className="ml-auto flex size-6 shrink-0 items-center justify-center">
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          ref={(element) => {
                            if (element) moreRefs.current.set(key, element);
                            else moreRefs.current.delete(key);
                          }}
                          variant="ghost"
                          size="icon-xs"
                          tabIndex={active ? 0 : -1}
                          aria-label={t("taskManager.connections.menu.more", { name: rowLabel })}
                          title={t("taskManager.connections.menu.more", { name: rowLabel })}
                          className={cn(
                            "transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 hover:opacity-100 focus-visible:opacity-100",
                            active ? "opacity-100" : "opacity-0"
                          )}
                        >
                          <MoreHorizontal />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-60">
                        {entries.map((entry) => {
                          if (entry.kind === "separator") {
                            return <DropdownMenuSeparator key={entry.id} />;
                          }
                          if (entry.kind === "hint") {
                            return (
                              <DropdownMenuLabel
                                key={entry.id}
                                className="text-muted-foreground flex items-start gap-2 text-xs font-normal"
                              >
                                <ShieldAlert className="mt-0.5 size-3.5 shrink-0" />
                                <span className="whitespace-normal">{entry.text}</span>
                              </DropdownMenuLabel>
                            );
                          }
                          const Icon = entry.icon;
                          return (
                            <DropdownMenuItem
                              key={entry.id}
                              variant={entry.variant}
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
                <div role="gridcell" aria-colindex={2} className="flex items-center gap-1">
                  <span className={cn(placeholder && "text-muted-foreground")}>
                    {placeholder
                      ? "—"
                      : t(`taskManager.connections.protocol.${connection.protocol}`)}
                  </span>
                  {!placeholder && connection.ipv6 && (
                    <Badge variant="secondary" className="px-1 py-0 text-[10px] font-normal">
                      {t("taskManager.connections.protocol.ipv6")}
                    </Badge>
                  )}
                </div>
                <div
                  role="gridcell"
                  aria-colindex={3}
                  className={cn(
                    "flex min-w-0 items-center gap-1.5 font-mono",
                    placeholder && "text-muted-foreground"
                  )}
                  title={placeholder ? t("taskManager.connections.hints.notListening") : local.full}
                >
                  <span className="flex size-3.5 shrink-0 items-center justify-center">
                    {pinned && (
                      <Star
                        className="size-3.5 fill-current text-amber-600 dark:text-amber-400"
                        aria-hidden
                      />
                    )}
                    {pinned && (
                      <span className="sr-only">{t("taskManager.connections.pinnedLabel")}</span>
                    )}
                  </span>
                  <span className="min-w-0 truncate">{local.address}</span>
                  <span className="shrink-0">{local.port}</span>
                </div>
                <span
                  role="gridcell"
                  aria-colindex={4}
                  className={cn(
                    "truncate font-mono",
                    (placeholder || connection.remoteAddress === null) && "text-muted-foreground"
                  )}
                  title={remote}
                >
                  {remote}
                </span>
                <div role="gridcell" aria-colindex={5} className="min-w-0">
                  <ConnectionsStatus state={connection.state} placeholder={placeholder} />
                </div>
                <span
                  role="gridcell"
                  aria-colindex={6}
                  className="text-muted-foreground truncate text-right font-mono tabular-nums"
                >
                  {placeholder ? "—" : connection.pid}
                </span>
              </div>
            </ConnectionsContextMenu>
          );
        })}
      </div>
    </div>
  );
});
