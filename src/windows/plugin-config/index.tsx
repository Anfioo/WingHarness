import { Component, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, Check, FileText, Loader2, RotateCw } from "lucide-react";
import { toast } from "sonner";
import {
  pluginsList,
  pluginsOpenFile,
  pluginsSaveFileConfig,
  type PluginConfigFileView,
  type PluginView,
} from "@/commands";
import { ConfigFieldRow } from "@/components/config-field-row";
import { TitleBar } from "@/components/title-bar";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { WindowFrame } from "@/components/window-frame";
import { useAppTranslation } from "@/hooks/use-app-translation";

/** How long to wait after the last keystroke before writing a file. */
const SAVE_DELAY = 400;

/**
 * Keeps a bad manifest from taking the whole window with it.
 *
 * Everything below renders data a plugin declared, and the window is frameless
 * and transparent: an uncaught render error unmounts the tree, and an unmounted
 * tree in a transparent window does not read as a crash — it reads as a window
 * that opens and then vanishes, with nothing to go on. A boundary turns that
 * into a message naming what went wrong.
 */
class RenderGuard extends Component<
  { message: string; children: ReactNode },
  { error: Error | null }
> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.error("The plugin config window failed to render:", error);
  }

  render() {
    const { error } = this.state;
    if (!error) {
      return this.props.children;
    }

    return (
      <div className="flex items-start gap-2 p-4 text-sm">
        <AlertTriangle className="text-foreground size-4 shrink-0" aria-hidden="true" />
        <div className="min-w-0 space-y-1">
          <div className="text-foreground font-medium">{this.props.message}</div>
          <div className="text-muted-foreground font-mono text-xs break-all">{error.message}</div>
        </div>
      </div>
    );
  }
}

/** The plugin this window was opened for, from its own URL. */
function pluginIdFromUrl(): string {
  return new URLSearchParams(window.location.search).get("id") ?? "";
}

type LoadState =
  | { kind: "loading" }
  | { kind: "ready"; plugin: PluginView }
  | { kind: "notFound" }
  | { kind: "broken"; message: string }
  | { kind: "loadFailed"; message: string };

export default function PluginConfigWindow() {
  const { t } = useAppTranslation();
  const [id] = useState(pluginIdFromUrl);
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setState({ kind: "loading" });

    pluginsList()
      .then((list) => {
        if (cancelled) return;
        const found = list.find((item) => item.id === id);
        if (!found) {
          setState({ kind: "notFound" });
          return;
        }
        if (found.error !== null) {
          setState({ kind: "broken", message: found.error });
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

  const failure = state.kind === "loadFailed" || state.kind === "broken";

  return (
    <WindowFrame
      titleBar={<TitleBar title={t("pluginConfig.title")} showPin showMaximize={true} />}
      contentClassName="flex flex-1 flex-col overflow-hidden"
    >
      <RenderGuard message={t("pluginConfig.renderFailed")}>
        {state.kind === "loading" ? (
          <div className="space-y-3 p-4">
            <Skeleton className="h-6 w-48" />
            <Skeleton className="h-32 w-full rounded-lg" />
          </div>
        ) : state.kind === "ready" ? (
          <ConfigBody plugin={state.plugin} />
        ) : (
          <div
            role={failure ? "alert" : undefined}
            className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 overflow-auto p-6 text-center"
          >
            <AlertTriangle className="text-foreground size-5 shrink-0" aria-hidden="true" />
            <p className="text-foreground max-w-md text-sm [overflow-wrap:anywhere] whitespace-pre-wrap">
              {state.kind === "notFound"
                ? t("pluginConfig.notFound")
                : state.kind === "broken"
                  ? t("plugins.broken", { message: state.message })
                  : t("pluginConfig.loadFailed")}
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
      </RenderGuard>
    </WindowFrame>
  );
}

function ConfigBody({ plugin }: { plugin: PluginView }) {
  const { t } = useAppTranslation();

  return (
    <TooltipProvider delayDuration={200}>
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="border-border flex shrink-0 flex-wrap items-center gap-2 border-b px-4 py-2">
          <span className="min-w-0 truncate text-sm font-medium">{plugin.name}</span>
          {plugin.version && (
            <span className="bg-secondary text-secondary-foreground shrink-0 rounded-full px-2 py-0.5 text-xs">
              {plugin.version}
            </span>
          )}
          <span
            className="text-muted-foreground ml-auto max-w-full min-w-0 truncate font-mono text-xs"
            title={plugin.dir}
          >
            {plugin.dir}
          </span>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-auto p-4">
          {plugin.files.length === 0 ? (
            <p className="text-muted-foreground text-sm">{t("plugins.noConfig")}</p>
          ) : (
            plugin.files.map((file) => (
              <ConfigFileBlock
                key={file.path}
                pluginId={plugin.id}
                pluginName={plugin.name}
                file={file}
              />
            ))
          )}
        </div>
      </div>
    </TooltipProvider>
  );
}

type SavePhase =
  | { kind: "idle" }
  | { kind: "pending" }
  | { kind: "saving" }
  | { kind: "saved" }
  | { kind: "error"; message: string };

/** One config source: its header, its declared fields, and its save state. */
function ConfigFileBlock({
  pluginId,
  pluginName,
  file,
}: {
  pluginId: string;
  pluginName: string;
  file: PluginConfigFileView;
}) {
  const { t } = useAppTranslation();
  const [values, setValues] = useState<Record<string, unknown>>(() =>
    Object.fromEntries(file.fields.map((field) => [field.key, field.value]))
  );
  const valuesRef = useRef(values);
  const [phase, setPhase] = useState<SavePhase>({ kind: "idle" });
  // Edits bump `version`; `savedVersion` only advances when the write for that
  // version resolves, so a late success can never stand in for a newer edit.
  const versionRef = useRef(0);
  const savedVersionRef = useRef(0);
  const timerRef = useRef<number | null>(null);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const translate = useRef(t);
  translate.current = t;
  const pluginNameRef = useRef(pluginName);
  pluginNameRef.current = pluginName;

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const runSave = useCallback(async () => {
    clearTimer();
    // A save already in flight drains newer edits itself in its loop, so a
    // queued call has nothing left to do here.
    if (inFlightRef.current) return;

    inFlightRef.current = true;
    if (mountedRef.current) setPhase({ kind: "saving" });

    try {
      // Serialise writes: one request at a time, always writing the latest
      // snapshot, until everything edited so far has been saved.
      while (versionRef.current !== savedVersionRef.current) {
        const target = versionRef.current;
        const snapshot = valuesRef.current;
        await pluginsSaveFileConfig(pluginId, file.path, snapshot);
        savedVersionRef.current = target;
        if (!mountedRef.current) break;
      }
      if (mountedRef.current && versionRef.current === savedVersionRef.current) {
        setPhase({ kind: "saved" });
      }
    } catch (error: unknown) {
      console.error("Failed to save plugin config:", error);
      if (mountedRef.current) {
        setPhase({ kind: "error", message: String(error) });
        toast.error(
          translate.current("plugins.saveFailed", {
            name: pluginNameRef.current,
            message: String(error),
          })
        );
      }
    } finally {
      inFlightRef.current = false;
    }
  }, [pluginId, file.path, clearTimer]);

  // Only a change the user made should be written back; simply mounting must
  // not rewrite the file. On the way out, a still-pending edit is sent once
  // best-effort rather than silently lost while the debounce timer is waiting.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearTimer();
      if (versionRef.current !== savedVersionRef.current) {
        void pluginsSaveFileConfig(pluginId, file.path, valuesRef.current).catch((error: unknown) =>
          console.error("Failed to save plugin config while closing:", error)
        );
      }
    };
  }, [pluginId, file.path, clearTimer]);

  const patch = (key: string, value: unknown) => {
    const next = { ...valuesRef.current, [key]: value };
    valuesRef.current = next;
    setValues(next);
    versionRef.current += 1;
    setPhase({ kind: "pending" });

    clearTimer();
    if (inFlightRef.current) return;
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      void runSave();
    }, SAVE_DELAY);
  };

  const openFile = async () => {
    try {
      await pluginsOpenFile(pluginId, file.path);
    } catch (error) {
      console.error("Failed to open a plugin config file:", error);
      toast.error(t("pluginConfig.openFileFailed", { message: String(error) }));
    }
  };

  const statusLabel =
    phase.kind === "pending"
      ? t("pluginConfig.unsaved")
      : phase.kind === "saving"
        ? t("pluginConfig.saving")
        : phase.kind === "saved"
          ? t("pluginConfig.saved")
          : phase.kind === "error"
            ? t("pluginConfig.notSaved")
            : null;

  // Keep the file's name visible when the directory part is too long: the
  // directory truncates, the basename does not.
  const separator = Math.max(file.path.lastIndexOf("/"), file.path.lastIndexOf("\\"));
  const dirPart = separator >= 0 ? file.path.slice(0, separator + 1) : "";
  const basePart = separator >= 0 ? file.path.slice(separator + 1) : file.path;

  return (
    <div className="min-w-0 rounded-lg border">
      <div className="border-border flex min-w-0 flex-wrap items-center gap-2 border-b px-3 py-2">
        <span className="bg-secondary text-secondary-foreground shrink-0 rounded px-1.5 py-0.5 font-mono text-xs uppercase">
          {file.fileType}
        </span>
        <Tooltip>
          <TooltipTrigger asChild>
            <span
              tabIndex={0}
              title={file.path}
              className="focus-visible:outline-foreground flex min-w-0 flex-1 basis-40 items-baseline rounded-sm font-mono text-xs focus-visible:outline-2 focus-visible:outline-offset-2"
            >
              <span className="text-muted-foreground min-w-0 shrink truncate">{dirPart}</span>
              <span className="text-foreground max-w-full shrink-0 truncate">{basePart}</span>
            </span>
          </TooltipTrigger>
          <TooltipContent side="bottom" className="max-w-[min(32rem,80vw)] break-all">
            {file.path}
          </TooltipContent>
        </Tooltip>
        {(file.external || file.startmust) && (
          <div className="flex shrink-0 items-center gap-1.5">
            {file.external && (
              <span className="border-border text-muted-foreground rounded border px-1.5 py-0.5 text-xs leading-none whitespace-nowrap">
                {t("pluginConfig.external")}
              </span>
            )}
            {file.startmust && (
              <span className="border-border text-muted-foreground rounded border px-1.5 py-0.5 text-xs leading-none whitespace-nowrap">
                {t("pluginConfig.required")}
              </span>
            )}
          </div>
        )}

        <div className="ml-auto flex shrink-0 items-center gap-2">
          <span
            role="status"
            className="text-muted-foreground flex min-w-24 shrink-0 items-center justify-end gap-1 text-xs"
          >
            <span className="sr-only">{file.path}: </span>
            {phase.kind === "saving" && (
              <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />
            )}
            {phase.kind === "saved" && <Check className="size-3.5 shrink-0" aria-hidden="true" />}
            {phase.kind === "error" && (
              <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
            )}
            {statusLabel && <span className="whitespace-nowrap">{statusLabel}</span>}
          </span>
          <Button
            variant="ghost"
            size="xs"
            onClick={() => void openFile()}
            aria-label={t("pluginConfig.openFile")}
          >
            <FileText className="size-3.5" aria-hidden="true" />
            {t("pluginConfig.openFile")}
          </Button>
        </div>
      </div>

      <div className="space-y-3 p-3">
        {phase.kind === "error" && (
          <div
            role="alert"
            className="border-border flex items-start gap-2 rounded-md border px-3 py-2 text-sm"
          >
            <AlertTriangle className="text-foreground mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <div className="min-w-0 flex-1 space-y-2">
              <p className="text-foreground [overflow-wrap:anywhere]">
                {t("pluginConfig.saveFailed", { message: phase.message })}
              </p>
              <Button type="button" variant="outline" size="sm" onClick={() => void runSave()}>
                <RotateCw className="size-3.5" aria-hidden="true" />
                {t("pluginPanel.retry")}
              </Button>
            </div>
          </div>
        )}

        {!file.exists && (
          <p className="text-muted-foreground text-xs">
            {t(file.external ? "pluginConfig.missingExternal" : "pluginConfig.missing")}
          </p>
        )}

        {file.fields.length === 0 ? (
          <p className="text-muted-foreground text-xs">{t("pluginConfig.noFields")}</p>
        ) : (
          file.fields.map((field) => (
            <ConfigFieldRow
              key={field.key}
              field={field}
              value={values[field.key]}
              onChange={(value) => patch(field.key, value)}
            />
          ))
        )}
      </div>
    </div>
  );
}
