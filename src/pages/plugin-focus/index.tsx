import { useEffect, useState } from "react";
import { AlertTriangle, Loader2, RotateCw } from "lucide-react";
import { pluginsBrowserCloseAll } from "@/commands";
import { AppShell } from "@/components/app-shell";
import { PluginPanel } from "@/components/plugin-panel";
import { Button } from "@/components/ui/button";
import { usePluginsStore } from "@/hooks/use-plugins-store";
import { usePluginsUp } from "@/hooks/use-plugins-up";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { DOCUMENT_ID } from "@/lib/document-id";
import { usePageActive } from "@/lib/page-active";
import { cn } from "@/lib/utils";

/** The plugin this page was opened for, from its own URL. */
function pluginIdFromUrl(): string {
  return new URLSearchParams(window.location.search).get("id") ?? "";
}

/**
 * One plugin, filling the main window with no tab bar.
 *
 * This is where a sidebar plugin's entry lands: the sidebar navigates to
 * `/plugin-focus?id=<pluginId>`, so a plugin switched to sidebar mode shows as
 * the whole page rather than as a tab among many.
 */
export default function PluginFocusPage() {
  const { t } = useAppTranslation();
  const { plugins, loaded, loading, error, refresh } = usePluginsStore();
  // The plugin this page was opened for, kept from its first render: with page
  // caching on the page outlives the URL that opened it.
  const [id] = useState(pluginIdFromUrl);
  const visible = usePageActive();

  const plugin = plugins.find((item) => item.id === id) ?? null;
  const usable =
    plugin !== null && plugin.error === null && plugin.enabled && (plugin.ui?.length ?? 0) > 0;

  const { up, known, refresh: refreshUp } = usePluginsUp(plugins);

  // Navigating away in-app unmounts this page, and `PluginBrowser`'s own cleanup
  // releases the webview then. This listener is the safety net for the case that
  // has no cleanup: the window itself going away, which would otherwise leave the
  // native webview painted over whatever comes next. Scoped to this window and
  // this page load, so a late call cannot reach a later document.
  useEffect(() => {
    const closePages = () =>
      void pluginsBrowserCloseAll("main", DOCUMENT_ID).catch((error: unknown) =>
        console.error("Failed to close plugin pages:", error)
      );

    window.addEventListener("pagehide", closePages);
    return () => window.removeEventListener("pagehide", closePages);
  }, []);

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

  // An unreadable list is not the same as a missing plugin: with a snapshot on
  // hand, an id missing from it may only be stale, so never call that missing.
  if ((error && plugins.length === 0) || (error && plugin === null)) {
    return (
      <AppShell>
        <div
          role="alert"
          className="border-border flex flex-1 flex-col items-center justify-center gap-3 rounded-lg border border-dashed p-8 text-center"
        >
          <AlertTriangle className="text-foreground size-7 shrink-0" aria-hidden="true" />
          <p className="text-sm font-medium">{t("plugins.loadFailed")}</p>
          <p className="text-muted-foreground max-w-md font-mono text-xs [overflow-wrap:anywhere] whitespace-pre-wrap">
            {error}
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

  if (plugin === null) {
    return (
      <AppShell>
        <div className="text-muted-foreground text-sm">{t("pluginFocus.missing")}</div>
      </AppShell>
    );
  }

  if (!usable) {
    const message =
      plugin.error !== null
        ? t("plugins.broken", { message: plugin.error })
        : !plugin.enabled
          ? t("pluginPanel.pluginDisabled")
          : t("pluginPanel.noPage");
    const failure = plugin.error !== null;
    return (
      <AppShell>
        <div
          role={failure ? "alert" : undefined}
          className="border-border flex flex-1 flex-col items-center justify-center gap-3 rounded-lg border border-dashed p-8 text-center"
        >
          <AlertTriangle className="text-foreground size-7 shrink-0" aria-hidden="true" />
          <p className="text-foreground max-w-md text-sm [overflow-wrap:anywhere] whitespace-pre-wrap">
            {message}
          </p>
          {error && <p className="text-muted-foreground max-w-md text-xs">{t("plugins.stale")}</p>}
        </div>
      </AppShell>
    );
  }

  return (
    <AppShell>
      <div className="flex min-h-0 flex-1 flex-col gap-2">
        {error && (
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
        )}
        <section className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-md border">
          <PluginPanel
            plugin={plugin}
            active={visible}
            up={up?.has(plugin.id) ?? false}
            known={known}
            onUpChanged={refreshUp}
          />
        </section>
      </div>
    </AppShell>
  );
}
