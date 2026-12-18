import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { Loader2, TriangleAlert } from "lucide-react";
import { FileSystem, Workbench } from "codelet/workbench";
import { extensions as extensionsView } from "codelet/extensions/extensions";
import { search } from "codelet/extensions/search";
import { AppShell } from "@/components/app-shell";
import { Button } from "@/components/ui/button";
import { PreviewTab } from "@/components/file-preview/preview-tab";
import { getConfig, notesWrite } from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";
import i18n from "@/i18n";
import { codeletStrings, createDomTranslator, localizeExtensions } from "@/lib/editor/codelet-i18n";
import { WorkbenchSurface } from "@/lib/editor/workbench-surface";
import { useEditorTabs } from "@/lib/editor/editor-tabs";
import { createMarkdownPreviewExtension } from "@/lib/editor/markdown-preview-extension";
import { createPreviewExtension } from "@/lib/editor/preview-extension";
import { useEditorAppearance } from "@/lib/editor/use-editor-appearance";
import { EDITOR_SURFACE_CLASS } from "@/lib/editor/typography";
import { loadWorkspace, startSync, useNotesSyncStore, type NotesSyncHandle } from "./store";

/** Loaded on first preview, so marked, KaTeX and highlight.js stay off this page's first paint. */
const MarkdownPreviewTab = lazy(() => import("@/lib/editor/markdown-preview-tab"));

/** Opens with one note so the first run is not a blank rectangle. */
const WELCOME_PATH = "/welcome.md";

type LoadPhase = "loading" | "readFailed" | "welcomeFailed" | "ready";

function SyncBanner({ onRetry }: { onRetry(): void }): React.JSX.Element {
  const { t } = useAppTranslation();
  const failed = useNotesSyncStore((state) => state.failed);
  const detail = useNotesSyncStore((state) => state.detail);
  const retrying = useNotesSyncStore((state) => state.retrying);
  const recovered = useNotesSyncStore((state) => state.recovered);

  return (
    <>
      {failed && (
        <div role="alert" className="flex shrink-0 items-start gap-2 border-b px-3 py-1.5 text-xs">
          <TriangleAlert className="text-foreground mt-0.5 size-3.5 shrink-0" />
          <p className="text-foreground min-w-0 flex-1 leading-4 [overflow-wrap:anywhere]">
            {t("notes.saveFailed", { message: detail })}
          </p>
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={retrying}
            onClick={onRetry}
            className="shrink-0"
          >
            {retrying ? t("notes.retrying") : t("notes.retry")}
          </Button>
        </div>
      )}
      <div role="status" aria-live="polite" className="sr-only">
        {recovered && !failed ? t("notes.syncRecovered") : ""}
      </div>
    </>
  );
}

export default function NotesPage() {
  const { t, language } = useAppTranslation();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const workbenchRef = useRef<Workbench | null>(null);
  // The filesystem outlives the workbench: `extensions` is a mount-time option,
  // so turning the Extensions view on or off rebuilds the shell — and the open
  // tabs and unsaved buffers have to survive that.
  const fsRef = useRef<FileSystem | null>(null);
  const openRef = useRef<string[]>([]);
  const activeRef = useRef<string | null>(null);
  const { theme, prefs } = useEditorAppearance();
  const [phase, setPhase] = useState<LoadPhase>("loading");
  const [retrying, setRetrying] = useState(false);
  /** Absolute notes directory, for the preview's asset reads; empty until config loads. */
  const [notesRoot, setNotesRoot] = useState("");
  // Only one host-drawn tab is visible at a time, and the workbench says which.
  const surface = useEditorTabs((state) => state.surface);

  const aliveRef = useRef(false);
  const initIdRef = useRef(0);
  const busyRef = useRef(false);
  const welcomeRef = useRef("");
  const syncRef = useRef<NotesSyncHandle | null>(null);
  const focusedOnceRef = useRef(false);
  const ready = phase === "ready";

  if (!fsRef.current) fsRef.current = new FileSystem();

  const finishReady = useCallback(() => {
    const fs = fsRef.current;
    if (!fs) return;
    openRef.current = fs.files().slice(0, 1);
    activeRef.current = openRef.current[0] ?? null;
    setPhase("ready");
  }, []);

  const initialize = useCallback(async () => {
    const fs = fsRef.current;
    if (!fs || busyRef.current) return;
    const id = ++initIdRef.current;
    busyRef.current = true;
    setRetrying(true);
    try {
      const [, config] = await Promise.all([loadWorkspace(fs), getConfig()]);
      if (!aliveRef.current || initIdRef.current !== id) return;
      // `<dataDir>/notes` is what the backend reads a note's path against, and
      // what the preview needs to turn a relative image into a readable path.
      setNotesRoot(`${config.dataDir.replace(/[\\/]+$/, "")}/notes`);

      const firstNote = fs.files()[0];
      if (!firstNote) {
        // First run: seed a welcome note before mounting so it opens as a tab
        // rather than appearing only after a manual refresh. The template is
        // taken once, at creation time; switching language later must not
        // rewrite a note the user may have edited.
        const welcome = i18n.t("notes.welcomeContent");
        welcomeRef.current = welcome;
        fs.write(WELCOME_PATH, welcome);
        try {
          await notesWrite(WELCOME_PATH, welcome);
        } catch (error) {
          console.error("notes welcome write:", error);
          if (aliveRef.current && initIdRef.current === id) setPhase("welcomeFailed");
          return;
        }
      }
      if (!aliveRef.current || initIdRef.current !== id) return;
      finishReady();
    } catch (error) {
      console.error("notes load:", error);
      if (aliveRef.current && initIdRef.current === id) setPhase("readFailed");
    } finally {
      if (initIdRef.current === id) {
        busyRef.current = false;
        if (aliveRef.current) setRetrying(false);
      }
    }
  }, [finishReady]);

  const retryWelcome = useCallback(async () => {
    const fs = fsRef.current;
    if (!fs || busyRef.current) return;
    const id = ++initIdRef.current;
    busyRef.current = true;
    setRetrying(true);
    try {
      // Only the failed write is retried. The in-memory draft already holds the
      // welcome note; it only counts as ready once the disk write succeeds.
      await notesWrite(WELCOME_PATH, welcomeRef.current);
      if (!aliveRef.current || initIdRef.current !== id) return;
      finishReady();
    } catch (error) {
      console.error("notes welcome write:", error);
      if (aliveRef.current && initIdRef.current === id) setPhase("welcomeFailed");
    } finally {
      if (initIdRef.current === id) {
        busyRef.current = false;
        if (aliveRef.current) setRetrying(false);
      }
    }
  }, [finishReady]);

  const handleRetry = () => {
    if (busyRef.current) return;
    if (phase === "welcomeFailed") void retryWelcome();
    else if (phase === "readFailed") void initialize();
  };

  // Load once: a remount — from the Extensions toggle, or a language change —
  // must not re-read disk over the buffers in memory.
  useEffect(() => {
    const fs = fsRef.current;
    if (!fs) return;
    aliveRef.current = true;
    void initialize();
    return () => {
      aliveRef.current = false;
      initIdRef.current += 1;
      busyRef.current = false;
    };
  }, [initialize]);

  // Sync starts only once the workspace is ready: while the welcome note is
  // still being written, a background reconcile would race that write and
  // surface a second failure for the same draft. The subscription is owned by
  // this effect alone, so retrying a failed init never stacks another.
  useEffect(() => {
    if (!ready) return;
    const fs = fsRef.current;
    if (!fs) return;
    const sync = startSync(fs);
    syncRef.current = sync;
    return () => {
      sync.dispose();
      syncRef.current = null;
    };
  }, [ready]);

  // Focus the workbench once the notes are actually ready, unless a modal
  // (the first-run migration gate or the vault prompt) is holding focus.
  useEffect(() => {
    if (!ready || focusedOnceRef.current) return;
    focusedOnceRef.current = true;
    if (document.querySelector('[role="dialog"]:not([hidden]), [role="alertdialog"]')) return;
    hostRef.current?.focus();
  }, [ready]);

  // Mount the shell once the notes are loaded, and again whenever the extension
  // set or the language changes — mount-time options both, so a rebuild is the
  // only way to change either.
  useEffect(() => {
    const host = hostRef.current;
    if (!host || !ready || !fsRef.current) return;

    const fs = fsRef.current;
    const strings = codeletStrings(language);
    const extensions = [
      search,
      ...(prefs.extensionsView ? [extensionsView] : []),
      createMarkdownPreviewExtension(),
      createPreviewExtension({ displayName: t("filePreview.title") }),
    ];
    const workbench = new Workbench({
      parent: host,
      fs,
      theme,
      open: openRef.current,
      active: activeRef.current ?? undefined,
      onOpen: (open, active) => {
        openRef.current = open;
        activeRef.current = active;
      },
      extensions: localizeExtensions(extensions, strings),
    });
    workbenchRef.current = workbench;
    // What the extensions did not contribute — menus, placeholders, the status
    // bar — is rewritten in place for as long as the shell stands.
    const domTranslator = strings ? createDomTranslator(host, strings) : null;
    return () => {
      domTranslator?.dispose();
      workbench.destroy();
      workbenchRef.current = null;
      // The shell took the panel down with it; the overlay it was covering must
      // not outlive the tab it belonged to.
      useEditorTabs.getState().reset();
    };
    // `theme` is applied by the effect below, so it is deliberately not a
    // dependency here — it would remount the shell on every light/dark flip.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- remount only on the extension set
  }, [ready, prefs.extensionsView, language]);

  // The theme may resolve after the workbench mounts (the app's dark class is
  // applied in a provider effect) and changes again on a settings edit.
  useEffect(() => {
    workbenchRef.current?.setTheme(theme);
  }, [theme]);

  return (
    <AppShell>
      <section className="border-border relative flex h-full min-h-[60vh] flex-1 flex-col overflow-hidden rounded-xl border">
        <SyncBanner onRetry={() => syncRef.current?.retry()} />
        {/* Mounted always so the ref is set before init runs; the workbench
            fills it once the notes have loaded. `editor-surface` is what the
            typography override attaches to. */}
        <div className="relative min-h-0 flex-1">
          <div
            ref={hostRef}
            tabIndex={-1}
            className={`h-full outline-none ${EDITOR_SURFACE_CLASS}`}
          />
          <WorkbenchSurface selector="main.cl-editor iframe" active={surface !== null}>
            {surface?.kind === "preview" && (
              <PreviewTab path={surface.path} name={surface.name} root={notesRoot} />
            )}
            {surface?.kind === "markdown" && (
              <Suspense
                fallback={
                  <div
                    role="status"
                    className="text-muted-foreground flex h-full items-center justify-center gap-2 text-sm"
                  >
                    <Loader2 className="size-4 animate-spin" />
                    <span>{t("notes.previewLoading")}</span>
                  </div>
                }
              >
                <MarkdownPreviewTab path={surface.path} root={notesRoot} />
              </Suspense>
            )}
          </WorkbenchSurface>
        </div>
        {!ready && (
          <div className="bg-background absolute inset-0 flex flex-col items-center justify-center gap-2 text-sm">
            {phase === "readFailed" || phase === "welcomeFailed" ? (
              <div
                role="alert"
                className="flex max-w-sm flex-col items-center gap-2 px-4 text-center"
              >
                <TriangleAlert className="text-foreground size-6" />
                <p className="text-foreground text-sm">
                  {t(phase === "welcomeFailed" ? "notes.welcomeSaveFailed" : "notes.loadFailed")}
                </p>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={retrying}
                  onClick={handleRetry}
                >
                  {retrying ? t("notes.retrying") : t("notes.retry")}
                </Button>
              </div>
            ) : (
              <div role="status" className="flex flex-col items-center gap-2">
                <Loader2 className="text-muted-foreground size-4 animate-spin" />
                <span className="text-foreground text-sm">{t("notes.loading")}</span>
              </div>
            )}
          </div>
        )}
      </section>
    </AppShell>
  );
}
