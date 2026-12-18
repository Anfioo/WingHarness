import { useCallback, useEffect, useRef, useState } from "react";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Code2,
  ExternalLink,
  Loader2,
  RotateCw,
} from "lucide-react";
import { toast } from "sonner";
import {
  pluginsBrowserBack,
  pluginsBrowserClose,
  pluginsBrowserDevtools,
  pluginsBrowserForward,
  pluginsBrowserNavigate,
  pluginsBrowserOpen,
  pluginsBrowserReload,
  pluginsBrowserSetBounds,
  pluginsBrowserSetVisible,
  pluginsBrowserUrl,
} from "@/commands";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { DEV_BUILD } from "@/lib/dev-flag";
import { DOCUMENT_ID, newRunId } from "@/lib/document-id";
import { useAppTranslation } from "@/hooks/use-app-translation";

/** How often to ask the page where it is. */
const URL_POLL_INTERVAL = 400;

/**
 * A plugin's own site, with the chrome that makes it usable inside the app.
 *
 * The page itself is a **native webview**, not an `<iframe>`: plugins send
 * `X-Frame-Options: DENY` (a browser then refuses to frame them), and an
 * iframe's address is unreadable across origins. The webview is an OS-level
 * view, so this component does two things an iframe would not need:
 *
 * 1. **Reserves the space.** The placeholder below keeps the app's layout
 *    honest, and its measured rectangle is what the webview is moved to. It has
 *    to be re-measured on anything that moves it — a window resize, a sidebar
 *    collapse, or a scroll of an ancestor.
 * 2. **Says when it is hidden.** CSS cannot hide a native view, so an inactive
 *    tab has to ask explicitly, or it would stay painted over the active one.
 */
export function PluginBrowser({
  id,
  name,
  initialUrl,
  active,
  host,
}: {
  id: string;
  name: string;
  /** The address the manifest declares, shown before the page reports its own. */
  initialUrl: string;
  /** Whether this pane's tab is the selected one. */
  active: boolean;
  /**
   * Label of the window this pane lives in. The native webview is attached to
   * that window, so the same plugin can be open in the main window and in a
   * plugin's own window at once without the two colliding. Defaults to the
   * window that rendered this component.
   */
  host?: string;
}) {
  const { t } = useAppTranslation();
  // Read once: the host is the window this component was rendered in, and that
  // never changes for a given mount.
  const [hostLabel] = useState(() => host ?? getCurrentWebviewWindow().label);
  const slot = useRef<HTMLDivElement>(null);
  const [address, setAddress] = useState(initialUrl);
  const [draft, setDraft] = useState(initialUrl);
  // The page is created asynchronously: until the backend answers there is
  // nothing for the navigation controls or the address field to act on, and a
  // failure needs to stay readable and retryable rather than leave an empty
  // address bar that looks operable.
  const [pageState, setPageState] = useState<"opening" | "open" | "error">("opening");
  const [openError, setOpenError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  // Avoids clobbering a half-typed address when the poll returns.
  const editing = useRef(false);

  const visible = active;
  const opened = pageState === "open";

  /** Sends the placeholder's current rectangle to the webview. */
  const syncBounds = useCallback(() => {
    const element = slot.current;
    // Nothing is placed before the page exists: the open call already put it at
    // the rectangle measured there, and asking sooner only colours the console
    // with an error about a webview that is still being built.
    if (!element || !opened) return;

    const rect = element.getBoundingClientRect();
    void pluginsBrowserSetBounds(hostLabel, id, {
      x: rect.left,
      y: rect.top,
      width: rect.width,
      height: rect.height,
    }).catch((error: unknown) => console.error("Failed to place a plugin page:", error));
  }, [hostLabel, id, opened]);

  // Create the page once, and take it down when this pane goes away.
  useEffect(() => {
    let cancelled = false;
    setPageState("opening");
    setOpenError(null);
    const rect = slot.current?.getBoundingClientRect();
    // Identifies this run of the effect, and with it this page's ownership on
    // the backend. React can run the effect again without unmounting the pane —
    // a remount, or the double-invoke of a development build — and that second
    // run reopens the page and claims it. The close below is scoped to this
    // run, so a cleanup that lands after the newer run has claimed the page does
    // nothing: without it the pane showed an address bar above a webview that
    // had just been closed underneath, and every call answered "not open".
    const run = newRunId();

    pluginsBrowserOpen(hostLabel, DOCUMENT_ID, run, id, {
      x: rect?.left ?? 0,
      y: rect?.top ?? 0,
      width: rect?.width ?? 1,
      height: rect?.height ?? 1,
    })
      .then(() => {
        if (!cancelled) setPageState("open");
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        console.error("Failed to open a plugin page:", error);
        setOpenError(String(error));
        setPageState("error");
        toast.error(t("pluginPanel.browserFailed", { name, message: String(error) }));
      });

    return () => {
      cancelled = true;
      void pluginsBrowserClose(hostLabel, DOCUMENT_ID, run, id).catch((error: unknown) =>
        console.error("Failed to close a plugin page:", error)
      );
    };
  }, [hostLabel, id, attempt]); // eslint-disable-line react-hooks/exhaustive-deps -- open once per host+id+attempt

  // Keep the page where the placeholder is. The observer catches layout changes
  // (window resize, sidebar collapse); the scroll listener catches the pane
  // being scrolled, which does not resize anything.
  useEffect(() => {
    const element = slot.current;
    if (!element) return;

    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(syncBounds);
    };

    const observer = new ResizeObserver(schedule);
    observer.observe(element);
    window.addEventListener("resize", schedule);
    document.addEventListener("scroll", schedule, true);

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", schedule);
      document.removeEventListener("scroll", schedule, true);
    };
  }, [syncBounds]);

  // Show and move only while this pane is the one on screen. Runs again once
  // the page exists, because until the open call has answered there is nothing
  // to show or hide — and a tab that is not the selected one has to stay hidden
  // rather than rely on the open call, which cannot know how the pane is placed.
  useEffect(() => {
    if (!opened) return;

    void pluginsBrowserSetVisible(hostLabel, id, visible).catch((error: unknown) =>
      console.error("Failed to show or hide a plugin page:", error)
    );
    if (visible) {
      syncBounds();
    }
  }, [hostLabel, id, visible, opened, syncBounds]);

  // Follow the page's address. A client-side router moving between routes is
  // not something the host is told about, so this is a poll rather than an
  // event — the same approach the reachability probe already uses.
  useEffect(() => {
    if (!visible || !opened) return;

    let cancelled = false;
    const tick = async () => {
      try {
        const current = await pluginsBrowserUrl(hostLabel, id);
        if (cancelled) return;
        setAddress(current);
        if (!editing.current) setDraft(current);
      } catch (error) {
        // The page can be closed under us while a tab is switching; that is not
        // worth reporting.
        console.debug("Could not read a plugin page address:", error);
      }
    };

    void tick();
    const timer = setInterval(() => void tick(), URL_POLL_INTERVAL);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [hostLabel, id, visible, opened]);

  const go = useCallback(async (move: () => Promise<void>) => {
    try {
      await move();
    } catch (error) {
      console.error("Plugin page navigation failed:", error);
      toast.error(String(error));
    }
  }, []);

  const submit = useCallback(
    (event: React.FormEvent) => {
      event.preventDefault();
      editing.current = false;

      const target = draft.trim();
      if (!target || target === address) return;

      // The backend rejects anything off the plugin's own origin; this only
      // spares a round trip on the obvious cases.
      void go(() => pluginsBrowserNavigate(hostLabel, id, target)).then(() => syncBounds());
    },
    [address, draft, go, hostLabel, id, syncBounds]
  );

  const controlsEnabled = visible && opened;

  return (
    <TooltipProvider delayDuration={200}>
      <div className="flex h-full min-h-0 flex-col">
        <form
          onSubmit={submit}
          className="bg-muted/20 flex h-8 shrink-0 items-center gap-1 border-b px-2"
        >
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={t("pluginPanel.back")}
                disabled={!controlsEnabled}
                onClick={() => void go(() => pluginsBrowserBack(hostLabel, id))}
              >
                <ArrowLeft className="size-3.5" aria-hidden="true" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top">{t("pluginPanel.back")}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={t("pluginPanel.forward")}
                disabled={!controlsEnabled}
                onClick={() => void go(() => pluginsBrowserForward(hostLabel, id))}
              >
                <ArrowRight className="size-3.5" aria-hidden="true" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top">{t("pluginPanel.forward")}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={t("pluginPanel.reload")}
                disabled={!controlsEnabled}
                onClick={() => void go(() => pluginsBrowserReload(hostLabel, id))}
              >
                <RotateCw className="size-3.5" aria-hidden="true" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top">{t("pluginPanel.reload")}</TooltipContent>
          </Tooltip>

          {/* Dev-only, like the window menu's entry: the inspector is not in a
              release build unless it was packaged with BUILD_DEV=1. It is the
              only way to see the page's cookies and web storage, because the
              page is a native view with no DOM the app can read. */}
          {DEV_BUILD && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t("pluginPanel.devtools")}
                  disabled={!controlsEnabled}
                  onClick={() =>
                    void pluginsBrowserDevtools(hostLabel, id).catch((error: unknown) =>
                      toast.error(String(error))
                    )
                  }
                >
                  <Code2 className="size-3.5" aria-hidden="true" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top">{t("pluginPanel.devtools")}</TooltipContent>
            </Tooltip>
          )}

          <Input
            value={draft}
            disabled={!controlsEnabled}
            className="h-6 flex-1 px-2 font-mono text-xs"
            aria-label={t("pluginPanel.address")}
            placeholder={t("pluginPanel.addressPlaceholder")}
            onFocus={() => {
              editing.current = true;
            }}
            onBlur={() => {
              editing.current = false;
              setDraft(address);
            }}
            onChange={(event) => setDraft(event.target.value)}
          />

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={t("pluginPanel.openExternal")}
                disabled={!address}
                onClick={() => {
                  if (!address) return;
                  void openUrl(address).catch((error: unknown) =>
                    toast.error(t("pluginPanel.openFailed", { message: String(error) }))
                  );
                }}
              >
                <ExternalLink className="size-3.5" aria-hidden="true" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top">{t("pluginPanel.openExternal")}</TooltipContent>
          </Tooltip>
        </form>

        {/* The space the webview is moved onto. The app draws nothing here — the
            native view covers it — but its box is what the placement is measured
            from, so it has to be laid out exactly like any other pane content. */}
        <div ref={slot} className="relative min-h-0 flex-1">
          {pageState === "opening" && (
            <div
              role="status"
              className="text-muted-foreground absolute inset-0 flex flex-col items-center justify-center gap-2 p-6 text-center text-sm"
            >
              <Loader2 className="size-5 animate-spin" aria-hidden="true" />
              <p>{t("pluginPanel.pageOpening")}</p>
            </div>
          )}
          {pageState === "error" && (
            <div
              role="alert"
              className="absolute inset-0 flex flex-col items-center justify-center gap-3 overflow-auto p-6 text-center"
            >
              <AlertTriangle className="text-foreground size-5 shrink-0" aria-hidden="true" />
              <p className="max-w-md text-sm [overflow-wrap:anywhere] whitespace-pre-wrap">
                {t("pluginPanel.browserFailed", { name, message: openError ?? "" })}
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setAttempt((count) => count + 1)}
              >
                <RotateCw className="size-3.5" aria-hidden="true" />
                {t("pluginPanel.retry")}
              </Button>
            </div>
          )}
        </div>
      </div>
    </TooltipProvider>
  );
}
