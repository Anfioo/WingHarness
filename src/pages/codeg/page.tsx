import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { AlertTriangle, Loader2, Play, RefreshCw, RotateCw, Square } from "lucide-react";
import { toast } from "sonner";
import {
  codegBrowserCloseAll,
  codegBrowserReload,
  codegSetLanguage,
  codegStart,
  codegState,
  codegStop,
  CODEG_STATUS_EVENT,
  type CodegMode,
  type CodegServerStatus,
  type CodegView,
} from "@/commands";
import { AppShell } from "@/components/app-shell";
import { CodegBrowser } from "@/components/codeg-browser";
import { CodegInstallPanel } from "@/components/codeg-install-panel";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { DOCUMENT_ID } from "@/lib/document-id";
import { usePageActive } from "@/lib/page-active";
import { cn } from "@/lib/utils";

/** Where a visit starts: Codeg's chat home. */
const CHAT_HOME = "/workspace";

/** Readable, selectable diagnostics shared by every failure panel on the page. */
const ERROR_DETAIL_CLASS =
  "bg-muted text-foreground focus-visible:outline-foreground max-h-40 overflow-auto rounded-md p-3 text-left font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere] select-text focus-visible:outline-2 focus-visible:outline-offset-2";

/** Codeg's own language code for the app's language. */
function codegLanguage(language: string): string {
  return language.startsWith("zh") ? "zh_cn" : "en";
}

/**
 * The Codeg page, in one of its two modes.
 *
 * Everything below the mode — the webview, the tab bar, the appearance and
 * language sync — is the same server and the same export either way; the mode
 * only decides which executable the start runs and what the page says when that
 * executable is not there.
 */
export function CodegApp({ mode }: { mode: CodegMode }) {
  const { t, language } = useAppTranslation();
  const [host] = useState(() => getCurrentWebviewWindow().label);
  const [view, setView] = useState<CodegView | null>(null);
  const [readState, setReadState] = useState<"loading" | "ready" | "failed">("loading");
  const [readFailure, setReadFailure] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<"start" | "stop" | null>(null);
  /** The last failure, shown next to the status instead of a spinner forever. */
  const [failure, setFailure] = useState<string | null>(null);
  /** Whether Codeg's stored language has been brought in line with the app's. */
  const [languageReady, setLanguageReady] = useState(false);
  const started = useRef(false);
  const mounted = useRef(true);
  /** The language written to Codeg last, so one change is one write. */
  const appliedLanguage = useRef<string | null>(null);
  /** Identifies the ready cycle a language write belongs to. */
  const languageRun = useRef(0);
  const activeTabRef = useRef<HTMLButtonElement>(null);
  const focusChromeAfterRead = useRef(false);
  const pageActive = usePageActive();

  const status: CodegServerStatus = view?.server ?? { status: "stopped" };
  const ready = status.status === "ready";
  const busy = busyAction !== null;
  /** An installed Codeg that has not been installed yet has nothing to start. */
  const installMissing = mode === "installed" && view !== null && !view.install.installed;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /**
   * The tab label for a route: translated where the route is a known one, and the
   * route itself otherwise — a settings section is named by Codeg's own path
   * segment, which is the only wording that exists for it.
   */
  const routeLabel = (path: string): string => {
    if (path === CHAT_HOME) return t("codeg.tabs.chat");
    if (path === "/settings") return t("codeg.tabs.settings");
    if (path.startsWith("/settings/")) {
      return `${t("codeg.tabs.settings")} · ${path.slice("/settings/".length)}`;
    }
    return path;
  };

  /** Brings the server up, reporting why when it will not. */
  const start = useCallback(async () => {
    setBusyAction("start");
    setFailure(null);
    try {
      const next = await codegStart(mode);
      setView((current) => (current ? { ...current, server: next } : current));
      if (next.status === "failed") setFailure(next.message);
    } catch (error) {
      console.error("Failed to start the Codeg server:", error);
      setFailure(String(error));
    } finally {
      setBusyAction(null);
    }
  }, [mode]);

  /**
   * Reads the state once: a failure is its own state with a retry, not an
   * unknown server that looks stopped.
   */
  const load = useCallback(async () => {
    setReadState("loading");
    setReadFailure(null);
    try {
      const next = await codegState();
      if (!mounted.current) return;
      setView(next);
      setReadState("ready");
      if (next.server.status === "ready" || started.current) return;
      if (mode === "installed" && !next.install.installed) return;
      started.current = true;
      void start();
    } catch (error: unknown) {
      if (!mounted.current) return;
      console.error("Failed to read the Codeg state:", error);
      focusChromeAfterRead.current = false;
      setReadState("failed");
      setReadFailure(String(error));
    }
  }, [mode, start]);

  const retryRead = useCallback(() => {
    focusChromeAfterRead.current = true;
    void load();
  }, [load]);

  // Read the configuration and the server's state on arrival, and start the
  // server if it is not up: the defaults are meant to just work, so nobody
  // should have to go to the settings window to press a button first. An
  // installed Codeg that was never installed is the one case a start cannot fix,
  // so the page puts the install panel there instead.
  useEffect(() => {
    void load();
  }, [load]);

  // The server can move while this page is on screen — restarted from the
  // settings window, stopped, or a crash. Told rather than polled, so the pane
  // turns into the error instead of keeping a dead server's page on top of it.
  useEffect(() => {
    const unlisten = listen<CodegServerStatus>(CODEG_STATUS_EVENT, (event) => {
      const next = event.payload;
      setView((current) => (current ? { ...current, server: next } : current));
      setFailure(next.status === "failed" ? next.message : null);
    });

    return () => {
      void unlisten.then((stop) => stop());
    };
  }, []);

  // Codeg keeps its language in its own database, so the app's language has to
  // be written there before the page is opened — the page reads it once, at
  // boot. Every language the app moves to reloads whatever page is open, and
  // every ready cycle writes again: a stop and start must not stay gated.
  useEffect(() => {
    if (!ready) {
      // The cycle is over: clear the applied mark and ignore any late response
      // from the write that belonged to it.
      languageRun.current += 1;
      appliedLanguage.current = null;
      setLanguageReady(false);
      return;
    }
    const target = codegLanguage(language);
    // A re-render must not write the same language twice: the write of the run
    // that got superseded could be the one that lands last.
    if (appliedLanguage.current === target) return;
    appliedLanguage.current = target;
    const run = ++languageRun.current;

    codegSetLanguage(target)
      .then(() => {
        if (languageRun.current !== run) return;
        setLanguageReady(true);
        // Reloaded unconditionally: the codeg page only reads the language at
        // boot, and nothing is open on the first visit, which is not a failure.
        void codegBrowserReload(host).catch((error: unknown) =>
          console.debug("The Codeg page was not open to reload:", error)
        );
      })
      .catch((error: unknown) => {
        if (languageRun.current !== run) return;
        appliedLanguage.current = null;
        // The page can still be used — it will just keep its own language.
        console.error("Failed to set the Codeg language:", error);
        toast.error(t("codeg.page.languageFailed", { message: String(error) }));
        setLanguageReady(true);
      });
  }, [ready, language, host, t]);

  // The sidebar navigates with plain links, so leaving this page is a full
  // document load and no React cleanup runs. The page's webview belongs to the
  // window, so without this it would outlive the page that asked for it.
  useEffect(() => {
    const closePages = () =>
      void codegBrowserCloseAll(host, DOCUMENT_ID).catch((error: unknown) =>
        console.error("Failed to close the Codeg page:", error)
      );

    window.addEventListener("pagehide", closePages);
    return () => window.removeEventListener("pagehide", closePages);
  }, [host]);

  // Tabs: one per Codeg route visited, in the order they were visited. The page
  // reports its own route, so opening Codeg's settings from inside adds a tab.
  const [visited, setVisited] = useState<string[]>([CHAT_HOME]);
  const [route, setRoute] = useState(CHAT_HOME);

  const onRoute = useCallback((path: string) => {
    setRoute(path);
    setVisited((current) => (current.includes(path) ? current : [...current, path]));
  }, []);

  // A successful read retry lands on the page chrome; put keyboard focus on its
  // current tab instead of leaving it on the removed retry button.
  useEffect(() => {
    if (!focusChromeAfterRead.current) return;
    if (readState !== "ready") return;
    if (!ready) {
      if (installMissing) focusChromeAfterRead.current = false;
      return;
    }
    focusChromeAfterRead.current = false;
    activeTabRef.current?.focus();
  }, [readState, ready, installMissing, route, languageReady]);

  // Keep the current tab in view when navigation adds or switches to it.
  useEffect(() => {
    activeTabRef.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [route, ready]);

  const stop = useCallback(async () => {
    setBusyAction("stop");
    setFailure(null);
    try {
      const next = await codegStop();
      setView((current) => (current ? { ...current, server: next } : current));
    } catch (error) {
      console.error("Failed to stop the Codeg server:", error);
      toast.error(String(error));
    } finally {
      setBusyAction(null);
    }
  }, []);

  const chrome = (
    <section className="flex h-full min-h-0 flex-1 flex-col overflow-hidden rounded-md border">
      <div className="bg-muted/40 flex h-10 shrink-0 items-center gap-1 border-b px-2">
        <TooltipProvider delayDuration={200}>
          <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
            {visited.map((path) => {
              const current = path === route;
              const label = routeLabel(path);
              return (
                <Tooltip key={path}>
                  <TooltipTrigger asChild>
                    <button
                      ref={current ? activeTabRef : undefined}
                      type="button"
                      aria-current={current ? "page" : undefined}
                      className={cn(
                        "relative flex h-7 shrink-0 items-center gap-1.5 rounded px-2.5 text-xs transition-colors",
                        "focus-visible:outline-foreground focus-visible:outline-2 focus-visible:outline-offset-2",
                        current
                          ? "bg-background text-foreground font-medium shadow-sm"
                          : "text-muted-foreground hover:bg-background/60 hover:text-foreground"
                      )}
                      onClick={() => setRoute(path)}
                    >
                      {current && (
                        <span
                          aria-hidden="true"
                          className="bg-foreground absolute inset-y-1 left-0 w-0.5 rounded-full"
                        />
                      )}
                      <span className="max-w-48 truncate pl-1">{label}</span>
                    </button>
                  </TooltipTrigger>
                  <TooltipContent
                    side="bottom"
                    align="start"
                    collisionPadding={8}
                    className="max-w-80 font-mono text-xs break-all"
                  >
                    {label}
                  </TooltipContent>
                </Tooltip>
              );
            })}
          </div>
        </TooltipProvider>

        <div className="ml-1 flex shrink-0 items-center gap-2">
          <Button
            variant="ghost"
            size="xs"
            className="h-7 shrink-0 px-2"
            title={t("codeg.page.restart")}
            disabled={busy}
            onClick={() => void start()}
          >
            <RotateCw className={cn(busyAction === "start" && "animate-spin")} />
            {t("codeg.page.restart")}
          </Button>
          <Button
            variant="ghost"
            size="xs"
            className="h-7 shrink-0 px-2"
            title={t("codeg.page.stop")}
            aria-label={t("codeg.page.stop")}
            disabled={busy}
            onClick={() => void stop()}
          >
            {busyAction === "stop" ? <Loader2 className="animate-spin" /> : <Square />}
          </Button>
        </div>
      </div>

      {/* One pane, one webview: moving between tabs navigates the page rather
          than stacking a second copy of Codeg. */}
      <div className="relative min-h-0 flex-1">
        {languageReady ? (
          <CodegBrowser host={host} route={route} active={pageActive} onRoute={onRoute} />
        ) : (
          <div
            role="status"
            className="text-muted-foreground flex h-full items-center justify-center gap-2 text-sm"
          >
            <Loader2 aria-hidden="true" className="size-4 animate-spin" />
            {t("codeg.page.loading")}
          </div>
        )}
      </div>
    </section>
  );

  if (readState === "loading") {
    return (
      <AppShell>
        <section className="border-border flex flex-1 items-center justify-center rounded-lg border border-dashed p-8">
          <div role="status" className="text-muted-foreground flex items-center gap-2 text-sm">
            <Loader2 aria-hidden="true" className="size-4 animate-spin" />
            {t("codeg.page.reading")}
          </div>
        </section>
      </AppShell>
    );
  }

  if (readState === "failed") {
    return (
      <AppShell>
        <section className="border-border flex flex-1 items-center justify-center rounded-lg border border-dashed p-8">
          <div className="w-full max-w-xl min-w-0 space-y-4 text-center">
            <div role="alert" className="space-y-3">
              <div className="flex items-center justify-center gap-2 text-sm font-medium">
                <AlertTriangle
                  aria-hidden="true"
                  className="size-4 shrink-0 text-red-600 dark:text-red-400"
                />
                {t("codeg.page.readFailed")}
              </div>
              {readFailure && (
                <p tabIndex={0} className={ERROR_DETAIL_CLASS}>
                  {readFailure}
                </p>
              )}
            </div>
            <Button size="sm" onClick={retryRead}>
              <RefreshCw />
              {t("codeg.page.retryRead")}
            </Button>
          </div>
        </section>
      </AppShell>
    );
  }

  // Nothing to start: the archive the app runs Codeg from was never installed,
  // so the page offers that instead of a start that could only fail.
  if (installMissing && view) {
    return (
      <AppShell>
        <section className="border-border flex flex-1 items-center justify-center rounded-lg border border-dashed p-8">
          <div className="w-full max-w-2xl min-w-0 space-y-4">
            <div className="space-y-1 text-center">
              <h2 className="flex items-center justify-center gap-2 text-sm font-medium">
                <AlertTriangle
                  aria-hidden="true"
                  className="text-muted-foreground size-4 shrink-0"
                />
                {t("codeg.page.installTitle")}
              </h2>
              <p className="text-muted-foreground text-xs">{t("codeg.page.installHint")}</p>
            </div>
            <CodegInstallPanel
              install={view.install}
              mode={mode}
              running={false}
              context="page"
              onInstalled={(installed) => {
                setView((current) => (current ? { ...current, install: installed } : current));
                started.current = true;
                void start();
              }}
            />
          </div>
        </section>
      </AppShell>
    );
  }

  // Not up yet: say what it is doing, and why when it failed. A failure is a
  // configuration mistake more often than not, so the message says where to look.
  if (!ready) {
    const failed = failure !== null || status.status === "failed";
    const message = failure ?? (status.status === "failed" ? status.message : null);
    const running = busyAction === "start" || status.status === "starting";
    const label = failed
      ? t("codeg.page.failed")
      : running
        ? t("codeg.page.starting")
        : t("codeg.page.stopped");

    return (
      <AppShell>
        <section className="border-border flex flex-1 items-center justify-center rounded-lg border border-dashed p-8">
          <div className="w-full max-w-xl min-w-0 space-y-4 text-center">
            <div role={failed ? "alert" : "status"} className="space-y-3">
              <div className="flex items-center justify-center gap-2 text-sm font-medium">
                {failed ? (
                  <AlertTriangle
                    aria-hidden="true"
                    className="size-4 shrink-0 text-red-600 dark:text-red-400"
                  />
                ) : running ? (
                  <Loader2 aria-hidden="true" className="size-4 animate-spin" />
                ) : (
                  <Square aria-hidden="true" className="text-muted-foreground size-4 shrink-0" />
                )}
                {label}
              </div>

              {message && (
                <p tabIndex={0} className={ERROR_DETAIL_CLASS}>
                  {message}
                </p>
              )}
            </div>

            <p className="text-muted-foreground text-xs">
              {mode === "dev" ? t("codeg.page.hintDev") : t("codeg.page.hintInstalled")}
            </p>

            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button size="sm" disabled={busy} onClick={() => void start()}>
                {busyAction === "start" ? (
                  <Loader2 aria-hidden="true" className="animate-spin" />
                ) : (
                  <Play />
                )}
                {t("codeg.page.start")}
              </Button>
              {view && (
                <span
                  tabIndex={0}
                  title={view.settings.url}
                  className="text-muted-foreground focus-visible:outline-foreground min-w-0 rounded-sm font-mono text-xs break-all select-text focus-visible:outline-2 focus-visible:outline-offset-2"
                >
                  {view.settings.url}
                </span>
              )}
            </div>
          </div>
        </section>
      </AppShell>
    );
  }

  return <AppShell>{chrome}</AppShell>;
}
