// The tab strip of a data source window: one tab per open query file and one
// per open table, plus the actions that create, close and reopen them.
//
// The strip keeps no state of its own. Every tab it shows comes from the window
// store and every change it makes goes back through one of the store's actions,
// which is also what persists `windows.json`. A second copy here could only
// drift from the one on disk.

import { useEffect, useRef, useState } from "react";
import { FileCode, FilePlus2, FolderOpen, RotateCcw, Table2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";
import { tabKey, useDatabaseStore } from "./store";
import { tabIcon, tabLabel } from "./tab-model";

/** The text of a rejected command, whatever shape it arrived in. */
function failureText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The tab strip. Tabs scroll sideways rather than wrapping, so the row keeps
 * the height the layout below it was measured against.
 */
export function TabBar({ onOpenQuery }: { onOpenQuery(): void }) {
  const { t } = useAppTranslation();

  const tabs = useDatabaseStore((state) => state.tabs);
  const active = useDatabaseStore((state) => state.active);
  const closedCount = useDatabaseStore((state) => state.closed.length);
  const select = useDatabaseStore((state) => state.select);
  const close = useDatabaseStore((state) => state.close);
  const reopenClosed = useDatabaseStore((state) => state.reopenClosed);
  const openQuery = useDatabaseStore((state) => state.openQuery);

  const tabRefs = useRef(new Map<string, HTMLButtonElement>());
  const newQueryRef = useRef<HTMLButtonElement>(null);
  const [focusTarget, setFocusTarget] = useState<string | "new" | null>(null);

  useEffect(() => {
    if (focusTarget === null) return;
    if (focusTarget === "new") newQueryRef.current?.focus();
    else tabRefs.current.get(focusTarget)?.focus();
    setFocusTarget(null);
  }, [focusTarget, tabs]);

  const newQuery = () => {
    openQuery().catch((error: unknown) => toast.error(failureText(error)));
  };

  const reopen = () => {
    reopenClosed().catch((error: unknown) => toast.error(failureText(error)));
  };

  /** Close a tab and leave focus on its neighbour, or on New query for the last tab. */
  const closeTab = (key: string) => {
    const index = tabs.findIndex((tab) => tabKey(tab) === key);
    const neighbor = tabs[index + 1] ?? tabs[index - 1];
    setFocusTarget(neighbor ? tabKey(neighbor) : "new");
    close(key);
  };

  // The store closes one tab at a time; the bulk menu items are that, repeated.
  // `tabs` is this render's snapshot, and its keys stay valid while the loop
  // runs, so closing through it visits every tab exactly once.
  const closeOthers = (keep: string) => {
    setFocusTarget(keep);
    for (const tab of tabs) {
      const key = tabKey(tab);
      if (key !== keep) close(key);
    }
  };

  const closeAll = () => {
    setFocusTarget("new");
    for (const tab of tabs) close(tabKey(tab));
  };

  return (
    <div className="bg-muted/40 flex shrink-0 items-stretch gap-1 border-b px-1 py-1">
      <div className="flex min-w-0 flex-1 items-stretch gap-1 overflow-x-auto">
        {tabs.map((tab) => {
          const key = tabKey(tab);
          const current = key === active;
          const label = tabLabel(tab, t);
          const Icon = tabIcon(tab) === "file-code" ? FileCode : Table2;
          const closeLabel = t("database.tab.closeNamed", { name: label });

          return (
            <ContextMenu key={key}>
              <ContextMenuTrigger asChild>
                <div
                  className={cn(
                    "relative flex shrink-0 items-center rounded-md text-xs",
                    current ? "bg-background shadow-sm" : "hover:bg-accent/60"
                  )}
                  onAuxClick={(event) => {
                    if (event.button !== 1) return;
                    event.preventDefault();
                    close(key);
                  }}
                >
                  <button
                    ref={(element) => {
                      if (element) tabRefs.current.set(key, element);
                      else tabRefs.current.delete(key);
                    }}
                    type="button"
                    className="focus-visible:outline-foreground flex max-w-56 items-center gap-1.5 rounded-md px-2 py-1 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid"
                    title={label}
                    aria-current={current ? "true" : undefined}
                    onClick={() => select(key)}
                  >
                    <Icon
                      className={cn(
                        "size-3.5 shrink-0",
                        current ? "text-foreground" : "text-muted-foreground"
                      )}
                    />
                    <span className="truncate">{label}</span>
                  </button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className="focus-visible:outline-foreground mr-1 focus-visible:ring-0 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid"
                    aria-label={closeLabel}
                    title={closeLabel}
                    onClick={() => closeTab(key)}
                  >
                    <X />
                  </Button>
                  {current && (
                    <span
                      aria-hidden="true"
                      className="bg-primary absolute inset-x-1.5 bottom-0 h-0.5 rounded-full"
                    />
                  )}
                </div>
              </ContextMenuTrigger>

              <ContextMenuContent>
                <ContextMenuItem onSelect={() => closeTab(key)}>
                  {t("database.tab.close")}
                </ContextMenuItem>
                <ContextMenuItem disabled={tabs.length < 2} onSelect={() => closeOthers(key)}>
                  {t("database.tab.closeOthers")}
                </ContextMenuItem>
                <ContextMenuItem onSelect={closeAll}>{t("database.tab.closeAll")}</ContextMenuItem>
                <ContextMenuSeparator />
                <ContextMenuItem disabled={closedCount === 0} onSelect={reopen}>
                  {t("database.tab.reopen")}
                </ContextMenuItem>
              </ContextMenuContent>
            </ContextMenu>
          );
        })}
      </div>

      <div className="flex shrink-0 items-center gap-0.5 pl-1">
        <Button
          ref={newQueryRef}
          variant="ghost"
          size="icon-xs"
          aria-label={t("database.workspace.newQuery")}
          title={t("database.workspace.newQuery")}
          onClick={newQuery}
        >
          <FilePlus2 />
        </Button>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={t("database.workspace.openQuery")}
          title={t("database.workspace.openQuery")}
          onClick={onOpenQuery}
        >
          <FolderOpen />
        </Button>
        <Button
          variant="ghost"
          size="icon-xs"
          disabled={closedCount === 0}
          aria-label={t("database.tab.reopen")}
          title={t("database.tab.reopen")}
          onClick={reopen}
        >
          <RotateCcw />
        </Button>
      </div>
    </div>
  );
}
