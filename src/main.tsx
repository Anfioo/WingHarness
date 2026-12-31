import { useAppTranslation } from "@/hooks/use-app-translation";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { AlertTriangle } from "lucide-react";
import React, { lazy, Suspense, useEffect, useState } from "react";
import ReactDOM from "react-dom/client";
import "./index.css";
import { initI18n } from "./i18n";
import { listen } from "@tauri-apps/api/event";
import { AppShell } from "./components/app-shell";
import { navigateApp, RouterProvider, useRouter } from "./lib/router";
import { UpdaterProvider } from "./hooks/use-updater";
import { PluginsProvider } from "@/hooks/use-plugins-store";
import { CustomIconsProvider } from "@/hooks/use-custom-icons";
import { SidebarProvider, useSidebarStore } from "@/hooks/use-sidebar-store";
import { PageActiveProvider } from "@/lib/page-active";
import { applyRestoredUiSettings } from "@/lib/backup-ui-settings";
import { openSettingsSection } from "@/lib/window";
import { installFrontendErrorLogging, reportFrontendError } from "@/lib/frontend-error-logging";

// Catch page errors before any module loads, including startup failures.
installFrontendErrorLogging();

// The developer deck listens for its hotkey and reports this page's resource
// use to its own window. `import.meta.env.DEV` is replaced at build time, so a
// release bundle drops this whole branch — and the module — instead of shipping
// a tool that only answers in debug builds.
if (import.meta.env.DEV) {
  void import("tauri-plugin-devdeck")
    .then(({ startDevdeck }) => startDevdeck())
    .catch((error) => console.warn("devdeck did not start:", error));
}

// Each window opens exactly one page, so the routes are dynamic imports: Vite
// splits them into their own chunks and a window only loads the page it shows
// instead of every page in the app.
function pageEntry(load: () => Promise<{ default: React.ComponentType }>) {
  let Component = lazy(load);
  return {
    get Component() {
      return Component;
    },
    retry() {
      Component = lazy(load);
      return Component;
    },
  };
}
const pageMap = {
  "/": pageEntry(() => import("./pages/project/index")),
  "/project-window": lazy(() => import("./pages/project/window")),
  "/git-repo": pageEntry(() => import("./pages/git-repo/index")),
  "/git-repo-window": lazy(() => import("./pages/git-repo/window")),
  "/svn-workspace": pageEntry(() => import("./pages/svn-workspace/index")),
  "/svn-workspace-window": lazy(() => import("./pages/svn-workspace/window")),
  "/svn-workspace-diff": lazy(() => import("./pages/svn-workspace/diff-window")),
  "/api-client": pageEntry(() => import("./pages/api-client/index")),
  "/api-client-window": lazy(() => import("./pages/api-client/window")),
  "/systools": pageEntry(() => import("./pages/systools/index")),
  "/vault-window": lazy(() => import("./pages/vault/window")),
  "/backup-window": lazy(() => import("./pages/backup/window")),
  "/systools-window": lazy(() => import("./pages/systools/window")),
  "/servers": pageEntry(() => import("./pages/servers/index")),
  "/archive": pageEntry(() => import("./pages/archive/index")),
  "/archive-progress": lazy(() => import("./pages/archive/progress-window")),
  "/browser": pageEntry(() => import("./pages/browser/index")),
  "/browser-credentials": lazy(() => import("./pages/browser/credentials-window")),
  "/mise": pageEntry(() => import("./pages/mise/index")),
  "/task-manager": pageEntry(() => import("./pages/task-manager/index")),
  "/keyboard-view": pageEntry(() => import("./pages/keyboard-view/index")),
  "/one-mail": pageEntry(() => import("./pages/one-mail/index")),
  "/system": lazy(() => import("./pages/system/index")),
  "/database": pageEntry(() => import("./pages/database/index")),
  "/database-window": lazy(() => import("./pages/database/window")),
  "/frp": pageEntry(() => import("./pages/frp/index")),
  "/md-editor": pageEntry(() => import("./pages/md-editor/index")),
  "/md-file-window": lazy(() => import("./pages/md-editor/window")),
  "/server-window": lazy(() => import("./pages/server-window/index")),
  "/private-registry": pageEntry(() => import("./pages/private-registry/index")),
  "/local-terminal": pageEntry(() => import("./pages/local-terminal/index")),
  "/scoop": pageEntry(() => import("./pages/scoop/index")),
  "/clash": pageEntry(() => import("./pages/clash/index")),
  "/plugins": pageEntry(() => import("./pages/plugins/index")),
  "/plugin-focus": pageEntry(() => import("./pages/plugin-focus/index")),
  "/mcp-hub": pageEntry(() => import("./pages/mcp-hub/index")),
  "/ai-config": pageEntry(() => import("./pages/ai-config/index")),
  "/claude-chat": pageEntry(() => import("./pages/claude-chat/index")),
  "/claude-history": pageEntry(() => import("./pages/claude-history/index")),
  "/claude-workflow": pageEntry(() => import("./pages/claude-workflow/index")),
  "/notes": pageEntry(() => import("./pages/notes/index")),
  "/moin": pageEntry(() => import("./pages/moin/index")),
  "/codeg": pageEntry(() => import("./pages/codeg/index")),
  "/codeg-dev": pageEntry(() => import("./pages/codeg/dev")),
  "/file-preview": pageEntry(() => import("./pages/file-preview/index")),
  "/preview-window": lazy(() => import("./pages/preview-window/index")),
  "/cc-switch": pageEntry(() => import("./pages/cc-switch/index")),
  "/about": lazy(() => import("./windows/about/index")),
  "/settings": lazy(() => import("./windows/settings/index")),
  "/terminal-profile-window": lazy(() => import("./windows/terminal-profile/index")),
  "/plugin-config": lazy(() => import("./windows/plugin-config/index")),
  "/plugin-window": lazy(() => import("./windows/plugin-window/index")),
  "/sidebar-manager": lazy(() => import("./windows/sidebar-manager/index")),
  "/tray-menu": lazy(() => import("./windows/tray-menu/index")),
  "/update": lazy(() => import("./windows/update/index")),
};

// Routes that are their own window (settings, about, the review/diff dialogs,
// the plugin windows, a Git repository) and so bring their own frame. Every
// other route is a page of the main window, which the router keeps wrapped in
// the shared app shell so the sidebar survives navigation. The Git picker is
// one of those pages; each repository it opens is a window of its own.
const standalonePaths = new Set([
  "/about",
  "/settings",
  "/terminal-profile-window",
  "/md-file-window",
  "/project-window",
  "/git-repo-window",
  "/svn-workspace-window",
  "/svn-workspace-diff",
  "/api-client-window",
  "/systools-window",
  "/vault-window",
  "/backup-window",
  "/archive-progress",
  "/server-window",
  "/database-window",
  "/browser-credentials",
  "/plugin-config",
  "/plugin-window",
  "/sidebar-manager",
  "/tray-menu",
  "/preview-window",
  "/update",
]);

/** A page the main window has opened and, with caching on, left mounted. */
type OpenPage = { key: string; pathname: string };

function PageFailure({ retry }: { retry: () => void }) {
  const { t } = useAppTranslation();
  const { navigate } = useRouter();
  return (
    <div className="flex flex-col items-start gap-3">
      <p role="alert" className="flex items-center gap-2 text-sm">
        <AlertTriangle className="size-4" />
        {t("shell.failed")}
      </p>
      <div className="flex gap-2">
        <Button size="sm" onClick={retry}>
          {t("shell.retry")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() => (window.history.length > 1 ? window.history.back() : navigate("/"))}
        >
          {t("shell.back")}
        </Button>
      </div>
    </div>
  );
}

class PageBoundary extends React.Component<
  { entry: ReturnType<typeof pageEntry>; pathname: string },
  { failed: boolean; Page: React.ComponentType }
> {
  state = { failed: false, Page: this.props.entry.Component };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: Error, info: React.ErrorInfo) {
    reportFrontendError(
      `page ${this.props.pathname} failed: ${error.stack ?? error.message}\n${info.componentStack ?? ""}`
    );
  }
  render() {
    const { Page, failed } = this.state;
    if (failed)
      return (
        <PageFailure
          retry={() => this.setState({ failed: false, Page: this.props.entry.retry() })}
        />
      );
    return <Page />;
  }
}
function PageLoading() {
  const { t } = useAppTranslation();
  return (
    <div role="status" className="flex flex-col gap-2 text-sm">
      {t("shell.loading")}
      <Skeleton className="h-4 w-36" />
    </div>
  );
}
function Page({ pathname }: { pathname: string }) {
  const entry = pageMap[pathname as keyof typeof pageMap] ?? pageMap["/"];
  if (!("Component" in entry)) {
    const Standalone = entry;
    return (
      <Suspense fallback={null}>
        <Standalone />
      </Suspense>
    );
  }
  return (
    <Suspense fallback={<PageLoading />}>
      <PageBoundary key={pathname} entry={entry} pathname={pathname} />
    </Suspense>
  );
}

function RoutedApp() {
  const { pathname, search } = useRouter();
  const { config } = useSidebarStore();
  const keepPages = config?.cachePages ?? false;
  const pageKey = `${pathname}${search}`;
  const [opened, setOpened] = useState<OpenPage[]>([]);

  // Another window or a clicked system notification can send this one to a
  // page — the tray popup's "Edit Tray Menu" row and the notification handler
  // do — and the router is the only thing that can change the URL without
  // reloading the document. Settings is its own window, so a route to it opens
  // that window on the named section instead of replacing the main page.
  // Addressed to `main` from the sender, so the listener the other windows
  // carry never fires.
  useEffect(() => {
    const unlisten = listen<string>("app:navigate", (event) => {
      const target = new URL(event.payload, window.location.origin);
      if (target.pathname === "/settings") {
        void openSettingsSection(target.searchParams.get("section") ?? "");
        return;
      }
      navigateApp(event.payload);
    });
    return () => {
      void unlisten.then((off) => off());
    };
  }, []);

  // With caching on, a page stays mounted once visited, so coming back to it
  // finds the same state instead of a rebuilt one; turning the setting off
  // closes them all.
  useEffect(() => {
    if (!keepPages) {
      setOpened((current) => (current.length === 0 ? current : []));
      return;
    }
    if (standalonePaths.has(pathname)) return;

    setOpened((current) =>
      current.some((page) => page.key === pageKey)
        ? current
        : [...current, { key: pageKey, pathname }]
    );
  }, [keepPages, pageKey, pathname]);

  if (standalonePaths.has(pathname)) {
    return <Page pathname={pathname} />;
  }

  if (!keepPages) {
    return (
      <AppShell>
        <Page pathname={pathname} />
      </AppShell>
    );
  }

  // The effect above runs after this render, so the page being opened right now
  // may not be in the list yet.
  const pages = opened.some((page) => page.key === pageKey)
    ? opened
    : [...opened, { key: pageKey, pathname }];

  return (
    <AppShell>
      {pages.map((page) => (
        // `contents` keeps a live page laid out exactly as if it were the only
        // child of the shell's scroller; `hidden` only takes it off screen, and
        // the provider tells a page that owns a native webview to hide it too.
        <div key={page.key} className={page.key === pageKey ? "contents" : "hidden"}>
          <PageActiveProvider value={page.key === pageKey}>
            <Page pathname={page.pathname} />
          </PageActiveProvider>
        </div>
      ))}
    </AppShell>
  );
}

// A restore may have brought UI settings back. They are applied before the
// first render so the restored theme and language are what the window paints
// with; a failure only logs, because the defaults are still usable.
void applyRestoredUiSettings()
  .catch((error) => console.error("Failed to apply restored UI settings:", error))
  .then(() => initI18n())
  .catch((error) => console.error("Failed to initialize translations:", error))
  .finally(() => {
    ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
      <React.StrictMode>
        <RouterProvider>
          <UpdaterProvider>
            <PluginsProvider>
              <CustomIconsProvider>
                <SidebarProvider>
                  <RoutedApp />
                </SidebarProvider>
              </CustomIconsProvider>
            </PluginsProvider>
          </UpdaterProvider>
        </RouterProvider>
      </React.StrictMode>
    );
  });
