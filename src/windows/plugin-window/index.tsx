import { useEffect, useState } from "react";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { AlertTriangle, RotateCw } from "lucide-react";
import { pluginsList, type PluginView } from "@/commands";
import { PluginPanel } from "@/components/plugin-panel";
import { TitleBar } from "@/components/title-bar";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { WindowFrame } from "@/components/window-frame";
import { usePluginsUp } from "@/hooks/use-plugins-up";
import { useAppTranslation } from "@/hooks/use-app-translation";

/** The plugin this window was opened for, from its own URL. */
function pluginIdFromUrl(): string {
  return new URLSearchParams(window.location.search).get("id") ?? "";
}

/**
 * What this window is showing. A failed read of the plugin list and a plugin
 * that is genuinely absent are different answers: the first can be retried
 * here, while the second means the manifest is gone, disabled, or has no page.
 */
type State =
  | { kind: "loading" }
  | { kind: "ready"; plugin: PluginView }
  | { kind: "loadFailed"; message: string }
  | { kind: "problem"; problem: "notFound" | "disabled" | "noPage" | "broken"; message?: string };

/**
 * One plugin's page in its own OS window.
 *
 * Opened from a plugin tab's right-click menu as `/plugin-window?id=<id>`. The
 * window is frameless and transparent, so `WindowFrame` supplies the chrome and
 * the message below is rendered inside it: an unmounted tree in a transparent
 * window does not read as a crash, it reads as a window that opens and then
 * vanishes with nothing to go on.
 *
 * `host` is passed explicitly so the native webview attaches to **this**
 * window — the same plugin can be open in the main window at the same time
 * without the two views colliding.
 *
 * The plugins page learns this window is open when it opens it, and learns it is
 * gone from the `plugin-window-closed` event the backend emits on destruction —
 * so this window announces nothing itself.
 */
export default function PluginWindow() {
  const { t } = useAppTranslation();
  const [id] = useState(pluginIdFromUrl);
  const [state, setState] = useState<State>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const host = getCurrentWebviewWindow().label;

  useEffect(() => {
    let cancelled = false;
    setState({ kind: "loading" });

    pluginsList()
      .then((list) => {
        if (cancelled) return;
        const found = list.find((item) => item.id === id);
        if (!found) {
          setState({ kind: "problem", problem: "notFound" });
          return;
        }
        if (found.error !== null) {
          setState({ kind: "problem", problem: "broken", message: found.error });
          return;
        }
        if (!found.enabled) {
          setState({ kind: "problem", problem: "disabled" });
          return;
        }
        // A plugin with no page to show cannot fill this window.
        if (!found.ui) {
          setState({ kind: "problem", problem: "noPage" });
          return;
        }
        setState({ kind: "ready", plugin: found });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        console.error("Failed to load the plugin:", error);
        setState({ kind: "loadFailed", message: String(error) });
      });

    return () => {
      cancelled = true;
    };
  }, [id, attempt]);

  const plugin = state.kind === "ready" ? state.plugin : null;
  // Only this one plugin is shown here, so the watch is just its own address.
  const { up, known, refresh } = usePluginsUp(plugin ? [plugin] : []);

  const failure =
    state.kind === "loadFailed" || (state.kind === "problem" && state.problem === "broken");

  return (
    <WindowFrame
      titleBar={<TitleBar title={t("pluginWindow.title")} showPin showMaximize />}
      contentClassName="flex flex-1 min-h-0 flex-col overflow-hidden"
    >
      {state.kind === "loading" ? (
        <div className="space-y-3 p-4">
          <Skeleton className="h-6 w-48" />
          <Skeleton className="h-32 w-full rounded-lg" />
        </div>
      ) : state.kind === "ready" ? (
        <PluginPanel
          plugin={state.plugin}
          active
          up={up?.has(state.plugin.id) ?? false}
          known={known}
          onUpChanged={refresh}
          host={host}
        />
      ) : (
        <div
          role={failure ? "alert" : undefined}
          className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 overflow-auto p-6 text-center"
        >
          <AlertTriangle className="text-foreground size-5 shrink-0" aria-hidden="true" />
          <p className="text-foreground max-w-md text-sm [overflow-wrap:anywhere] whitespace-pre-wrap">
            {state.kind === "loadFailed"
              ? t("pluginWindow.loadFailed")
              : state.problem === "notFound"
                ? t("pluginPanel.notInstalled")
                : state.problem === "disabled"
                  ? t("pluginPanel.pluginDisabled")
                  : state.problem === "noPage"
                    ? t("pluginPanel.noPage")
                    : t("plugins.broken", { message: state.message ?? "" })}
          </p>
          {state.kind === "loadFailed" && (
            <>
              <p className="text-muted-foreground max-w-md font-mono text-xs [overflow-wrap:anywhere] whitespace-pre-wrap">
                {state.message}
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
            </>
          )}
        </div>
      )}
    </WindowFrame>
  );
}
