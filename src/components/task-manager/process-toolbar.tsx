// Ported from Argus (https://github.com/Ray-lea/Argus), AGPL-3.0-or-later.
// See docs/UPSTREAM_PROJECTS.md for the porting record.

// The processes tab toolbar: the three views, search, sorting, pause and
// refresh, plus the hint that some columns and actions need the service.

import { useEffect, useRef, useState } from "react";
import {
  ArrowDownWideNarrow,
  ArrowUpDown,
  ArrowUpNarrowWide,
  Info,
  LayoutGrid,
  List,
  ListTree,
  Loader2,
  MonitorCog,
  Pause,
  Play,
  RefreshCw,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useAppTranslation } from "@/hooks/use-app-translation";
import {
  SORT_DESC_FIRST,
  SORT_KEYS,
  type ProcessSort,
  type ProcessSortKey,
  type ProcessView,
} from "@/lib/task-manager/process-sections";
import { cn } from "@/lib/utils";
import { SearchField } from "./search-field";

const VIEWS: { view: ProcessView; icon: typeof LayoutGrid; labelKey: string }[] = [
  { view: "apps", icon: LayoutGrid, labelKey: "taskManager.process.view.apps" },
  { view: "tree", icon: ListTree, labelKey: "taskManager.process.view.tree" },
  { view: "list", icon: List, labelKey: "taskManager.process.view.list" },
];

export type ProcessToolbarProps = {
  active: boolean;
  query: string;
  onQueryChange: (query: string) => void;
  view: ProcessView;
  onViewChange: (view: ProcessView) => void;
  sort: ProcessSort;
  onSortChange: (sort: ProcessSort) => void;
  showNetwork: boolean;
  paused: boolean;
  onTogglePaused: () => void;
  onRefresh: () => Promise<void>;
  overviewOpen: boolean;
  onToggleOverview: () => void;
  processCount: number;
  serviceReady: boolean;
};

export function ProcessToolbar({
  active,
  query,
  onQueryChange,
  view,
  onViewChange,
  sort,
  onSortChange,
  showNetwork,
  paused,
  onTogglePaused,
  onRefresh,
  overviewOpen,
  onToggleOverview,
  processCount,
  serviceReady,
}: ProcessToolbarProps) {
  const { t } = useAppTranslation();
  const inputRef = useRef<HTMLInputElement>(null);
  const [refreshing, setRefreshing] = useState(false);

  // "/" focuses search only while this tab is active and no overlay owns keys.
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.defaultPrevented) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (
        document.querySelector(
          '[role="menu"][data-state="open"], [role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"], [role="listbox"][data-state="open"]'
        )
      ) {
        return;
      }
      event.preventDefault();
      inputRef.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active]);

  const sortKeys = SORT_KEYS.filter((key) => showNetwork || key !== "net");

  const handleRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <SearchField
          inputRef={inputRef}
          value={query}
          onChange={onQueryChange}
          placeholder={t("taskManager.process.search.placeholder")}
          ariaLabel={t("taskManager.process.search.aria")}
          clearLabel={t("taskManager.process.search.clear")}
          shortcutHint
        />

        <div
          role="group"
          aria-label={t("taskManager.process.view.label")}
          className="border-border bg-card flex h-8 shrink-0 items-center gap-0.5 rounded-lg border p-0.5"
        >
          {VIEWS.map((option) => {
            const Icon = option.icon;
            const isActive = view === option.view;
            return (
              <button
                key={option.view}
                type="button"
                aria-pressed={isActive}
                title={t(option.labelKey)}
                onClick={() => onViewChange(option.view)}
                className={cn(
                  "focus-visible:outline-foreground flex h-full items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 @max-xl:px-1.5",
                  isActive
                    ? "bg-accent text-foreground"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <Icon className="size-3.5 shrink-0" aria-hidden />
                <span className="hidden sm:inline">{t(option.labelKey)}</span>
              </button>
            );
          })}
        </div>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm" className="shrink-0">
              <ArrowUpDown />
              {t(`taskManager.process.sort.key.${sort.key}`)}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            <DropdownMenuLabel>{t("taskManager.process.sort.label")}</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={sort.key}
              onValueChange={(value) => {
                const key = value as ProcessSortKey;
                onSortChange({ key, desc: SORT_DESC_FIRST[key] });
              }}
            >
              {sortKeys.map((key) => (
                <DropdownMenuRadioItem key={key} value={key}>
                  {t(`taskManager.process.sort.key.${key}`)}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => onSortChange({ ...sort, desc: !sort.desc })}>
              {sort.desc ? <ArrowDownWideNarrow /> : <ArrowUpNarrowWide />}
              {t(
                sort.desc
                  ? "taskManager.process.sort.descending"
                  : "taskManager.process.sort.ascending"
              )}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <Button
          variant="outline"
          size="icon-sm"
          aria-label={t("taskManager.process.overview")}
          title={t("taskManager.process.overview")}
          aria-pressed={overviewOpen}
          onClick={onToggleOverview}
        >
          <MonitorCog />
        </Button>

        {paused ? (
          <Button variant="outline" size="sm" onClick={onTogglePaused}>
            <Play />
            {t("taskManager.actions.resume")}
          </Button>
        ) : (
          <>
            <Button
              variant="outline"
              size="icon-sm"
              aria-label={t("taskManager.process.pause")}
              title={t("taskManager.process.pause")}
              onClick={onTogglePaused}
            >
              <Pause />
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={refreshing}
              aria-busy={refreshing || undefined}
              onClick={() => void handleRefresh()}
            >
              {refreshing ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <RefreshCw className="size-4" />
              )}
              {t(refreshing ? "taskManager.snapshot.refreshing" : "taskManager.actions.refresh")}
            </Button>
          </>
        )}

        <span className="text-muted-foreground shrink-0 text-xs whitespace-nowrap tabular-nums">
          {t("taskManager.process.count", { count: processCount })}
        </span>
      </div>

      {!serviceReady && (
        <div className="text-muted-foreground flex items-start gap-2 rounded-lg border border-dashed px-3 py-1.5 text-xs">
          <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span>{t("taskManager.process.serviceHint")}</span>
        </div>
      )}
    </div>
  );
}
