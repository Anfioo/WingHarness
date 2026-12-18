import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ExternalLink, Loader2, Package, RotateCw } from "lucide-react";
import { toast } from "sonner";
import { pluginsBrowserCloseAll, type PluginView } from "@/commands";
import { AppShell } from "@/components/app-shell";
import { PluginPanel } from "@/components/plugin-panel";
import { Button } from "@/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { usePluginsUp } from "@/hooks/use-plugins-up";
import { usePluginWindows } from "@/hooks/use-plugin-windows";
import { usePluginsStore } from "@/hooks/use-plugins-store";
import { useSidebarStore } from "@/hooks/use-sidebar-store";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { DOCUMENT_ID } from "@/lib/document-id";
import { usePageActive } from "@/lib/page-active";
import { placedIds } from "@/lib/sidebar-config";
import { cn } from "@/lib/utils";

/** Plugins that can fill a pane: readable, enabled, and pointing at a page. */
function panelable(plugins: PluginView[]): PluginView[] {
  return plugins.filter(
    (plugin) => plugin.error === null && plugin.enabled && (plugin.ui?.length ?? 0) > 0
  );
}

export default function PluginsPage() {
  const { t } = useAppTranslation();
  const { plugins: allPlugins, loaded, loading, error: loadError, refresh } = usePluginsStore();
  const { config } = useSidebarStore();

  // Only plugins shown as tabs: one the sidebar manager placed in the layout has
  // no tab here — the sidebar is its entry point.
  const panelablePlugins = useMemo(() => panelable(allPlugins), [allPlugins]);
  const plugins = useMemo(() => {
    const placed = config ? placedIds(config).plugins : new Set<string>();
    return panelablePlugins.filter((plugin) => !placed.has(plugin.id));
  }, [panelablePlugins, config]);

  const [activeId, setActiveId] = useState<string | null>(null);
  // Panes start lazily: a plugin should not be launched by a visit to a tab the
  // user never opened. Once visited a pane stays mounted, so switching tabs does
  // not reload the plugin's page and lose whatever was on it.
  const [visited, setVisited] = useState<string[]>([]);
  // Which plugins are up, shared by every pane. Decided by whether each plugin's
  // address answers, so a page served by an instance this app did not start
  // still counts as running.
  const { up, known: upKnown, refresh: refreshUp } = usePluginsUp(allPlugins);
  // Plugin pages open in their own window: their tab is greyed out here.
  const { openIds, openWindow } = usePluginWindows();
  // A native webview stays painted while this page is cached but off screen.
  const pageActive = usePageActive();
  const switchButtonRef = useRef<HTMLButtonElement>(null);
  const tabRefs = useRef(new Map<string, HTMLButtonElement>());

  // Keep the selection valid as plugins come and go (a tab moved to the sidebar
  // removes itself from this list).
  useEffect(() => {
    if (plugins.length === 0) return;
    if (activeId && plugins.some((plugin) => plugin.id === activeId)) return;
    const first = plugins[0].id;
    setActiveId(first);
    setVisited((current) => (current.includes(first) ? current : [...current, first]));
  }, [plugins, activeId]);

  // The sidebar navigates with plain links, so leaving this page is a full
  // document load and no React cleanup runs. A plugin's page is a native
  // webview owned by the window, which means it would outlive the page that
  // asked for it and stay painted over whatever came next — so it is closed
  // here, on the way out. Scoped both to this window and to this page load: a
  // page open in a plugin's own window is not ours to close, and a call that
  // lands after the next page has begun opening its own pages must not reach
  // them.
  useEffect(() => {
    const closePages = () =>
      void pluginsBrowserCloseAll("main", DOCUMENT_ID).catch((error: unknown) =>
        console.error("Failed to close plugin pages:", error)
      );

    window.addEventListener("pagehide", closePages);
    return () => window.removeEventListener("pagehide", closePages);
  }, []);

  const select = useCallback((id: string) => {
    setActiveId(id);
    setVisited((current) => (current.includes(id) ? current : [...current, id]));
  }, []);

  const openInWindow = useCallback(
    (plugin: PluginView) => {
      void openWindow(plugin).catch((error: unknown) => {
        console.error("Failed to open a plugin window:", error);
        toast.error(t("pluginPanel.openWindowFailed", { message: String(error) }));
      });
    },
    [openWindow, t]
  );

  const active = plugins.find((plugin) => plugin.id === activeId) ?? plugins[0];
  const activeIdValue = active?.id ?? null;
  const activeInWindow = active ? openIds.has(active.id) : false;
  const wasActiveInWindow = useRef<boolean | null>(null);

  // Keyboard landing and return: opening the active plugin's window moves focus
  // to the switch button in the placeholder, and closing that window brings it
  // back to the tab the plugin came from.
  useEffect(() => {
    if (activeIdValue === null) return;
    if (wasActiveInWindow.current === null) {
      wasActiveInWindow.current = activeInWindow;
      return;
    }
    if (activeInWindow && !wasActiveInWindow.current) {
      switchButtonRef.current?.focus();
    } else if (!activeInWindow && wasActiveInWindow.current) {
      const focused = document.activeElement;
      if (!focused || focused === document.body) {
        tabRefs.current.get(activeIdValue)?.focus();
      }
    }
    wasActiveInWindow.current = activeInWindow;
  }, [activeInWindow, activeIdValue]);

  if (!loaded) {
    return (
      <AppShell>
        <div className="text-muted-foreground flex items-center gap-2 text-sm">
          <Loader2 className="size-4 animate-spin" aria-hidden="true" />
          {t("pluginPanel.loading")}
        </div>
      </AppShell>
    );
  }

  if (loadError && allPlugins.length === 0) {
    return (
      <AppShell>
        <div
          role="alert"
          className="border-border flex flex-1 flex-col items-center justify-center gap-3 rounded-lg border border-dashed p-8 text-center"
        >
          <AlertTriangle className="text-foreground size-7 shrink-0" aria-hidden="true" />
          <p className="text-sm font-medium">{t("plugins.loadFailed")}</p>
          <p className="text-muted-foreground max-w-md font-mono text-xs [overflow-wrap:anywhere] whitespace-pre-wrap">
            {loadError}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={loading}
            className="focus-visible:outline-foreground focus-visible:outline-2 focus-visible:outline-offset-2"
            onClick={() => void refresh()}
          >
            <RotateCw className={cn("size-3.5", loading && "animate-spin")} aria-hidden="true" />
            {t("pluginPanel.retry")}
          </Button>
        </div>
      </AppShell>
    );
  }

  const staleBanner = loadError ? (
    <div
      role="status"
      className="border-border flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-sm"
    >
      <AlertTriangle className="text-foreground size-4 shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1">{t("plugins.stale")}</span>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={loading}
        className="focus-visible:outline-foreground focus-visible:outline-2 focus-visible:outline-offset-2"
        onClick={() => void refresh()}
      >
        <RotateCw className={cn("size-3.5", loading && "animate-spin")} aria-hidden="true" />
        {t("pluginPanel.retry")}
      </Button>
    </div>
  ) : null;

  if (plugins.length === 0) {
    const allInSidebar = panelablePlugins.length > 0;
    return (
      <AppShell>
        <div className="flex min-h-0 flex-1 flex-col gap-2">
          {staleBanner}
          <div className="border-border flex flex-1 flex-col items-center justify-center gap-3 rounded-lg border border-dashed p-8 text-center">
            <Package className="text-muted-foreground size-8" aria-hidden="true" />
            <p className="text-sm font-medium">
              {allInSidebar ? t("pluginPanel.allInSidebar") : t("pluginPanel.empty")}
            </p>
            <p className="text-muted-foreground max-w-md text-xs">
              {allInSidebar ? t("pluginPanel.allInSidebarHint") : t("pluginPanel.emptyHint")}
            </p>
          </div>
        </div>
      </AppShell>
    );
  }

  return (
    <AppShell>
      <TooltipProvider delayDuration={200}>
        <div className="flex min-h-0 flex-1 flex-col gap-2">
          {staleBanner}
          <section className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-md border">
            {/* Tab bar: one tab per plugin that has a page to show. A plugin whose
                own window is open keeps its tab, greyed out — clicking it would only
                fight the window for the same page. */}
            <div className="bg-muted/40 flex h-10 shrink-0 items-center gap-1 border-b px-2">
              <div
                role="group"
                aria-label={t("plugins.title")}
                className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
              >
                {plugins.map((plugin) => {
                  const isActive = plugin.id === active.id;
                  const inWindow = openIds.has(plugin.id);

                  const tab = (
                    <button
                      key={plugin.id}
                      ref={(element) => {
                        if (element) tabRefs.current.set(plugin.id, element);
                        else tabRefs.current.delete(plugin.id);
                      }}
                      type="button"
                      disabled={inWindow}
                      aria-pressed={isActive}
                      title={
                        inWindow ? `${plugin.name} — ${t("pluginPanel.inWindow")}` : plugin.name
                      }
                      className={cn(
                        "focus-visible:outline-foreground relative flex h-7 shrink-0 items-center gap-1.5 rounded px-2.5 text-xs transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px]",
                        inWindow
                          ? "border-border text-muted-foreground cursor-not-allowed border border-dashed"
                          : isActive
                            ? "bg-background after:bg-foreground font-medium shadow-sm after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:rounded-full"
                            : "text-muted-foreground hover:bg-background/60 hover:text-foreground"
                      )}
                      onClick={() => select(plugin.id)}
                    >
                      <Package className="size-3.5 shrink-0" aria-hidden="true" />
                      <span className="max-w-40 truncate" title={plugin.name}>
                        {plugin.name}
                      </span>
                    </button>
                  );

                  return (
                    <ContextMenu key={plugin.id}>
                      <ContextMenuTrigger asChild>{tab}</ContextMenuTrigger>
                      <ContextMenuContent>
                        <ContextMenuItem disabled={inWindow} onSelect={() => openInWindow(plugin)}>
                          {t("pluginPanel.openWindow")}
                        </ContextMenuItem>
                      </ContextMenuContent>
                    </ContextMenu>
                  );
                })}
              </div>
              {/* Keyboard-reachable counterpart to the tab context menu: open the
                  active plugin in its own window without relying on a right click. */}
              {!activeInWindow && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={t("pluginPanel.openWindowNamed", { name: active.name })}
                      className="focus-visible:outline-foreground shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2"
                      onClick={() => openInWindow(active)}
                    >
                      <ExternalLink className="size-3.5" aria-hidden="true" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="top">
                    {t("pluginPanel.openWindowNamed", { name: active.name })}
                  </TooltipContent>
                </Tooltip>
              )}
            </div>

            {activeInWindow ? (
              // The active plugin moved into its own window: keep its place and
              // offer the way across instead of leaving an empty pane or
              // switching to an unrelated plugin behind the user's back.
              <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 overflow-auto p-6 text-center">
                <ExternalLink className="text-muted-foreground size-7" aria-hidden="true" />
                <div className="min-w-0 space-y-1">
                  <p className="text-sm font-medium [overflow-wrap:anywhere]">{active.name}</p>
                  <p className="text-muted-foreground max-w-md text-xs">
                    {t("pluginPanel.inWindowBody", { name: active.name })}
                  </p>
                </div>
                <Button
                  ref={switchButtonRef}
                  type="button"
                  size="sm"
                  className="focus-visible:outline-foreground focus-visible:outline-2 focus-visible:outline-offset-2"
                  onClick={() => openInWindow(active)}
                >
                  <ExternalLink className="size-3.5" aria-hidden="true" />
                  {t("pluginPanel.switchToWindow")}
                </Button>
              </div>
            ) : (
              // Panes: only the visited ones exist, and all of them stay mounted.
              // A plugin whose own window is open is skipped — its page lives there
              // now, and painting a second copy here would just fight it.
              <div className="relative min-h-0 flex-1">
                {plugins
                  .filter((plugin) => visited.includes(plugin.id) && !openIds.has(plugin.id))
                  .map((plugin) => (
                    <div
                      key={plugin.id}
                      className={cn("absolute inset-0", plugin.id !== active.id && "hidden")}
                    >
                      <PluginPanel
                        plugin={plugin}
                        active={plugin.id === active.id && pageActive}
                        up={up?.has(plugin.id) ?? false}
                        known={upKnown}
                        onUpChanged={refreshUp}
                      />
                    </div>
                  ))}
              </div>
            )}
          </section>
        </div>
      </TooltipProvider>
    </AppShell>
  );
}
