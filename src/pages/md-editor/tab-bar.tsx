import { useCallback, useEffect, useRef } from "react";
import type { ReactNode } from "react";
import { ChevronDown, FileText, Plus, RefreshCw, TriangleAlert, X } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useMdEditorStore } from "./store";
import { RecentEntryContent } from "./recent-entry";
import type { MdRecentEntry, MdTabState } from "./types";

export interface TabBarProps {
  tabs: MdTabState[];
  activeId: string | null;
  recent: MdRecentEntry[];
  onSelect(id: string): void;
  /** Resolves to whether the tab actually closed; a cancelled prompt returns false. */
  onClose(id: string): Promise<boolean> | void;
  onNew(): void;
  onOpen(): void;
  onOpenRecent(path: string): void;
  /** Trailing controls, e.g. the view-mode switch. */
  children?: ReactNode;
}

export function TabBar(props: TabBarProps) {
  const { tabs, activeId, recent, onSelect, onClose, onNew, onOpen, onOpenRecent, children } =
    props;
  const { t } = useAppTranslation();
  const recentFailed = useMdEditorStore((state) => state.recentFailed);
  const recentLoading = useMdEditorStore((state) => state.recentLoading);
  const refreshRecent = useMdEditorStore((state) => state.refreshRecent);

  const selectRefs = useRef(new Map<string, HTMLButtonElement>());
  const newButtonRef = useRef<HTMLButtonElement | null>(null);
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  // Set before the async close starts, so the tab strip can move focus to the
  // neighbour (or the New button) once the store has actually removed the tab.
  const pendingFocusRef = useRef<{ closedId: string; index: number } | null>(null);

  useEffect(() => {
    const pending = pendingFocusRef.current;
    if (!pending) return;
    if (tabs.some((tab) => tab.id === pending.closedId)) return;
    pendingFocusRef.current = null;
    const next = tabs[Math.min(pending.index, tabs.length - 1)];
    if (next) selectRefs.current.get(next.id)?.focus();
    else newButtonRef.current?.focus();
  }, [tabs]);

  const startClose = useCallback(
    (id: string) => {
      const index = tabsRef.current.findIndex((tab) => tab.id === id);
      const pending = { closedId: id, index: Math.max(index, 0) };
      pendingFocusRef.current = pending;
      void Promise.resolve(onClose(id)).then((closed) => {
        if (!closed && pendingFocusRef.current === pending) pendingFocusRef.current = null;
      });
    },
    [onClose]
  );

  const handleTabListKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    if (!target || target.getAttribute("role") !== "tab") return;
    const currentIndex = tabs.findIndex((tab) => tab.id === activeId);

    if (event.key === "Delete") {
      const id = target.dataset.tabId;
      if (id) {
        event.preventDefault();
        startClose(id);
      }
      return;
    }

    let nextIndex: number | null = null;
    if (event.key === "ArrowRight") {
      nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % tabs.length;
    } else if (event.key === "ArrowLeft") {
      nextIndex =
        currentIndex < 0 ? tabs.length - 1 : (currentIndex - 1 + tabs.length) % tabs.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = tabs.length - 1;
    }
    if (nextIndex === null || tabs.length === 0) return;

    event.preventDefault();
    const next = tabs[nextIndex];
    onSelect(next.id);
    selectRefs.current.get(next.id)?.focus();
  };

  return (
    <div className="flex h-9 shrink-0 items-center gap-1 border-b px-1">
      <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
        <div
          role="tablist"
          aria-label={t("mdEditor.tab.listLabel")}
          onKeyDown={handleTabListKeyDown}
          className="flex min-w-0 items-center gap-1"
        >
          {tabs.map((tab) => {
            const active = tab.id === activeId;
            const dirty = tab.content !== tab.savedContent;
            const closeLabel = t("mdEditor.tab.closeNamed", { name: tab.name });
            const selectLabel = `${tab.name}${dirty ? t("mdEditor.tab.unsavedSuffix") : ""}`;
            return (
              <div
                key={tab.id}
                className={cn(
                  "group relative flex h-7 max-w-48 min-w-0 shrink-0 items-center rounded-sm text-xs select-none",
                  active ? "bg-accent text-accent-foreground" : "text-muted-foreground"
                )}
                onAuxClick={(event) => {
                  if (event.button === 1) {
                    event.preventDefault();
                    startClose(tab.id);
                  }
                }}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={active}
                  aria-label={selectLabel}
                  tabIndex={active ? 0 : -1}
                  data-tab-id={tab.id}
                  title={tab.path ?? tab.name}
                  ref={(element) => {
                    if (element) selectRefs.current.set(tab.id, element);
                    else selectRefs.current.delete(tab.id);
                  }}
                  onClick={() => onSelect(tab.id)}
                  className={cn(
                    "focus-visible:outline-foreground flex h-7 min-w-0 flex-1 cursor-default items-center gap-1.5 rounded-sm px-2 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid",
                    !active && "hover:bg-accent/50"
                  )}
                >
                  <span className="truncate">{tab.name}</span>
                  {dirty && (
                    <span
                      aria-hidden
                      className="bg-foreground size-1.5 shrink-0 rounded-full opacity-70 group-focus-within:hidden group-hover:hidden"
                    />
                  )}
                </button>
                <button
                  type="button"
                  aria-label={closeLabel}
                  title={closeLabel}
                  onClick={() => startClose(tab.id)}
                  className={cn(
                    "hover:bg-foreground/10 focus-visible:outline-foreground flex size-6 shrink-0 items-center justify-center rounded-sm focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid",
                    dirty
                      ? "pointer-events-none opacity-0 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100"
                      : "opacity-60 group-hover:opacity-100 hover:opacity-100"
                  )}
                >
                  <X className="size-3" />
                </button>
                {active && (
                  <span
                    aria-hidden
                    className="pointer-events-none absolute inset-x-2 bottom-0 h-0.5 rounded-full bg-current"
                  />
                )}
              </div>
            );
          })}
        </div>

        <button
          ref={newButtonRef}
          type="button"
          aria-label={t("mdEditor.empty.new")}
          title={t("mdEditor.empty.new")}
          onClick={onNew}
          className="text-muted-foreground hover:bg-accent/50 hover:text-foreground focus-visible:outline-foreground flex size-6 shrink-0 items-center justify-center rounded-sm focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid"
        >
          <Plus className="size-3.5" />
        </button>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={t("mdEditor.empty.open")}
              title={t("mdEditor.empty.open")}
              className="text-muted-foreground hover:bg-accent/50 hover:text-foreground focus-visible:outline-foreground flex size-6 shrink-0 items-center justify-center rounded-sm focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid"
            >
              <ChevronDown className="size-3.5" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            className="max-h-[min(24rem,var(--radix-dropdown-menu-content-available-height))] w-72 max-w-[calc(100vw-1rem)]"
          >
            <DropdownMenuItem onSelect={onOpen}>
              <FileText />
              {t("mdEditor.empty.open")}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>{t("mdEditor.empty.recent")}</DropdownMenuLabel>
            {recentFailed ? (
              <>
                <div className="text-foreground flex items-start gap-1.5 px-2 py-1.5 text-xs">
                  <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                    {t("mdEditor.empty.recentFailed")}
                  </span>
                </div>
                <DropdownMenuItem disabled={recentLoading} onSelect={() => void refreshRecent()}>
                  <RefreshCw className={cn("size-4", recentLoading && "animate-spin")} />
                  {t("mdEditor.empty.retry")}
                </DropdownMenuItem>
              </>
            ) : recent.length === 0 ? (
              <div className="text-muted-foreground px-2 py-1.5 text-xs">
                {t("mdEditor.empty.recentEmpty")}
              </div>
            ) : (
              <div className="max-h-64 overflow-y-auto">
                {recent.map((entry) => (
                  <DropdownMenuItem
                    key={entry.path}
                    disabled={entry.missing}
                    title={entry.path}
                    onSelect={() => onOpenRecent(entry.path)}
                    className="items-start"
                  >
                    <RecentEntryContent entry={entry} />
                    <span className="sr-only">{entry.path}</span>
                  </DropdownMenuItem>
                ))}
              </div>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {children && <div className="flex shrink-0 items-center gap-1">{children}</div>}
    </div>
  );
}
