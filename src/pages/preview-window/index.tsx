// The standalone preview window: one file or folder at a time, following the
// file manager's selection, with the arrow keys stepping through a
// multi-selection and Space / Escape closing it.
//
// The window is declared hidden by `tauri.conf.json` and shown by the space
// agent; the viewer itself lives in `PreviewHost`.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { X } from "lucide-react";
import { inspectFile } from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useSpacePreviewPreferences } from "@/hooks/use-space-preview-preferences";
import { confirmDialog } from "@/components/confirm";
import { closeTab as dropTab, visibleTabs } from "@/lib/space-preview/preview-tabs";
import { usePreviewWindowSession } from "@/lib/space-preview/window-session";
import { PreviewHost } from "@/components/space-preview/host";
import { PreviewWindowFrame } from "@/components/space-preview/window/window-frame";
import { PreviewTabStrip } from "@/components/space-preview/window/tab-strip";
import { SelectionBar } from "@/components/space-preview/window/selection-bar";
import { previewKeyAllowed } from "@/components/space-preview/viewers/keyboard";

export default function PreviewWindow() {
  const { t } = useAppTranslation();
  const { entries, current, index, text, showId, setCurrentPath, next, previous, close } =
    usePreviewWindowSession();
  const { preferences } = useSpacePreviewPreferences();
  const tabsEnabled = preferences.tabs;
  const [closed, setClosed] = useState<Set<string>>(() => new Set());
  const [saving, setSaving] = useState(false);
  const [dropNotice, setDropNotice] = useState(false);
  const dirty = useRef(false);
  const savingRef = useRef(false);
  const pendingDiscard = useRef<Promise<boolean> | null>(null);
  const currentRef = useRef(current);
  currentRef.current = current;

  const handleDirtyChange = useCallback((value: boolean) => {
    dirty.current = value;
  }, []);

  const handleSavingChange = useCallback((value: boolean) => {
    savingRef.current = value;
    setSaving(value);
  }, []);

  const confirmDiscard = useCallback((): Promise<boolean> => {
    if (savingRef.current) return Promise.resolve(false);
    if (!dirty.current) return Promise.resolve(true);
    if (pendingDiscard.current) return Promise.resolve(false);
    const entry = currentRef.current;
    const request = confirmDialog({
      title: t("spacePreview.editor.discardConfirm", {
        defaultValue: "Discard the unsaved changes?",
      }),
      description: t("spacePreview.editor.discardDescription", {
        defaultValue: "Your unsaved edits to {{name}} will be lost.",
        name: entry?.name ?? "",
      }),
      path: entry?.path,
      confirmLabel: t("spacePreview.editor.discardAction", { defaultValue: "Discard changes" }),
      destructive: true,
    });
    pendingDiscard.current = request;
    return request.finally(() => {
      if (pendingDiscard.current === request) pendingDiscard.current = null;
    });
  }, [t]);

  // A new hand-off brings a fresh set of tabs.
  useEffect(() => {
    setClosed(new Set());
  }, [showId]);

  const tabs = useMemo(
    () => (tabsEnabled ? visibleTabs(entries, closed) : []),
    [tabsEnabled, entries, closed]
  );
  const activeEntry = tabsEnabled
    ? (tabs.find((tab) => tab.path === current?.path) ?? tabs[0] ?? null)
    : current;

  // The session owns the active index; a tab that closed itself hands the
  // viewer to its neighbour, so point the session there too.
  useEffect(() => {
    if (tabsEnabled && activeEntry && activeEntry.path !== current?.path) {
      setCurrentPath(activeEntry.path);
    }
  }, [tabsEnabled, activeEntry, current?.path, setCurrentPath]);

  const selectTab = useCallback(
    async (path: string): Promise<boolean> => {
      if (path === currentRef.current?.path) return true;
      if (savingRef.current) return false;
      if (!(await confirmDiscard())) return false;
      if (savingRef.current) return false;
      setCurrentPath(path);
      return true;
    },
    [confirmDiscard, setCurrentPath]
  );

  const closeTabAt = useCallback(
    async (path: string): Promise<string | null> => {
      if (path === currentRef.current?.path) {
        if (savingRef.current || !(await confirmDiscard())) return null;
        if (savingRef.current) return null;
      }
      const result = dropTab(tabs, currentRef.current?.path ?? null, path);
      setClosed((previous) => new Set(previous).add(path));
      if (!result.activePath) {
        void close();
        return null;
      }
      if (result.activePath !== currentRef.current?.path) setCurrentPath(result.activePath);
      return result.activePath;
    },
    [close, confirmDiscard, setCurrentPath, tabs]
  );

  // Previous/next share the same discard guard whether they come from the
  // selection bar or the arrow keys.
  const stepFile = useCallback(
    async (direction: 1 | -1) => {
      if (savingRef.current || pendingDiscard.current) return;
      if (!(await confirmDiscard())) return;
      if (savingRef.current) return;
      await (direction > 0 ? next() : previous());
    },
    [confirmDiscard, next, previous]
  );

  // Space and Escape put the window away; unsaved edits must be asked about
  // first, exactly like the host's own close button does.
  const requestClose = useCallback(async () => {
    if (savingRef.current) return;
    if (!(await confirmDiscard())) return;
    if (savingRef.current) return;
    await close();
  }, [close, confirmDiscard]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!previewKeyAllowed(event)) return;
      if (event.ctrlKey || event.altKey || event.metaKey) return;

      switch (event.key) {
        case "Escape":
          if (event.repeat) return;
          event.preventDefault();
          void requestClose();
          return;
        case " ":
          event.preventDefault();
          if (!event.repeat) void requestClose();
          return;
        case "ArrowUp":
        case "ArrowLeft":
          event.preventDefault();
          void stepFile(-1);
          return;
        case "ArrowDown":
        case "ArrowRight":
          event.preventDefault();
          void stepFile(1);
          return;
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [requestClose, stepFile]);

  const openDropped = useCallback(
    async (paths: string[]) => {
      let readable = false;
      for (const path of paths) {
        const info = await inspectFile(path).catch(() => null);
        // A path that cannot be read is skipped.
        if (!info) continue;
        readable = true;
        if (savingRef.current) return;
        // Cancelling the discard confirmation is not a read failure.
        if (!(await confirmDiscard())) return;
        if (savingRef.current) return;
        setDropNotice(false);
        setCurrentPath(info.path);
        return;
      }
      if (!readable) setDropNotice(true);
    },
    [confirmDiscard, setCurrentPath]
  );

  // Drops arrive on the webview, not on a DOM element.
  useEffect(() => {
    let unlisten: UnlistenFn | undefined;
    let cancelled = false;

    void getCurrentWebview()
      .onDragDropEvent((event) => {
        if (event.payload.type === "drop") void openDropped(event.payload.paths);
      })
      .then((stop) => {
        if (cancelled) stop();
        else unlisten = stop;
      })
      .catch((error: unknown) => console.error("Failed to watch for dropped files:", error));

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [openDropped]);

  return (
    <PreviewWindowFrame
      onClose={() => void requestClose()}
      bar={
        <SelectionBar
          index={index}
          total={entries.length}
          disabled={!current || saving}
          onPrevious={() => void stepFile(-1)}
          onNext={() => void stepFile(1)}
        />
      }
    >
      <div className="flex h-full min-h-0 flex-col">
        {dropNotice && (
          <div
            role="status"
            aria-live="polite"
            className="border-border bg-card text-foreground flex shrink-0 items-start gap-2 border-b px-3 py-1.5 text-xs"
          >
            <span className="min-w-0 flex-1">
              {t("spacePreview.window.dropFailed", {
                defaultValue:
                  "None of the dropped files can be previewed. Drag a readable file here to try again.",
              })}
            </span>
            <button
              type="button"
              aria-label={t("spacePreview.window.dismiss", { defaultValue: "Dismiss" })}
              title={t("spacePreview.window.dismiss", { defaultValue: "Dismiss" })}
              className="hover:bg-accent focus-visible:outline-foreground -m-0.5 flex size-6 shrink-0 items-center justify-center rounded focus-visible:outline-2 focus-visible:-outline-offset-2"
              onClick={() => setDropNotice(false)}
            >
              <X className="size-3.5" />
            </button>
          </div>
        )}
        {/* The window is hidden until the agent hands files over, so the viewer
            only exists from the first hand-off on. */}
        {showId > 0 && (
          <div className="flex min-h-0 flex-1 flex-col">
            {tabsEnabled && tabs.length > 1 && (
              <PreviewTabStrip
                tabs={tabs}
                activePath={activeEntry?.path ?? null}
                onSelect={selectTab}
                onClose={closeTabAt}
              />
            )}
            <div className="min-h-0 flex-1">
              <PreviewHost
                key={showId}
                mode="window"
                target={activeEntry}
                text={text}
                onDirtyChange={handleDirtyChange}
                onSavingChange={handleSavingChange}
              />
            </div>
          </div>
        )}
      </div>
    </PreviewWindowFrame>
  );
}
