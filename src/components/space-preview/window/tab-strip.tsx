// The tab strip above the viewer in the standalone window.

import { useCallback, useEffect, useRef } from "react";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { stepTab } from "@/lib/space-preview/preview-tabs";
import type { PreviewEntry } from "@/lib/space-preview/window-session";

interface PreviewTabStripProps {
  tabs: PreviewEntry[];
  activePath: string | null;
  /** Returns whether the selection was accepted (false when a discard was cancelled). */
  onSelect: (path: string) => boolean | Promise<boolean>;
  /** Returns the path that should receive focus after closing, if any. */
  onClose: (path: string) => string | null | Promise<string | null>;
}

export function PreviewTabStrip({ tabs, activePath, onSelect, onClose }: PreviewTabStripProps) {
  const { t } = useAppTranslation();
  const listRef = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<string | null>(null);
  const busy = useRef(false);

  const findTab = useCallback((path: string) => {
    const list = listRef.current;
    if (!list) return undefined;
    return Array.from(list.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
      (candidate) => candidate.dataset.path === path
    );
  }, []);

  const focusTab = useCallback(
    (path: string) => {
      const button = findTab(path);
      if (!button) return;
      button.focus();
      button.scrollIntoView({ block: "nearest", inline: "nearest" });
    },
    [findTab]
  );

  // Focus only after the committed active tab changed (a cancelled discard
  // leaves the active tab and focus where they are).
  useEffect(() => {
    const path = pendingFocus.current;
    if (!path || path !== activePath) return;
    pendingFocus.current = null;
    focusTab(path);
  }, [activePath, tabs, focusTab]);

  const selectByKeyboard = async (nextPath: string) => {
    if (busy.current) return;
    busy.current = true;
    // Recorded before the async selection so a commit that lands while a discard
    // confirmation is settling is not missed by the activePath effect above.
    pendingFocus.current = nextPath;
    try {
      const accepted = await onSelect(nextPath);
      if (!accepted) {
        if (pendingFocus.current === nextPath) pendingFocus.current = null;
        return;
      }
      // The discard dialog restores focus to the old tab on its own frame;
      // focus the newly active tab again after that (two frames if the first
      // one lands before the commit).
      const focusWhenActive = () => {
        const button = findTab(nextPath);
        if (!button || button.getAttribute("aria-selected") !== "true") return false;
        if (pendingFocus.current === nextPath) pendingFocus.current = null;
        focusTab(nextPath);
        return true;
      };
      requestAnimationFrame(() => {
        if (focusWhenActive()) return;
        requestAnimationFrame(focusWhenActive);
      });
    } finally {
      busy.current = false;
    }
  };

  const closeByKeyboard = async (path: string) => {
    const nextPath = await onClose(path);
    if (!nextPath) return;
    requestAnimationFrame(() => focusTab(nextPath));
  };

  return (
    <div
      ref={listRef}
      className="border-border bg-card flex h-8 shrink-0 items-stretch gap-0 overflow-x-auto border-b"
      role="tablist"
      aria-label={t("spacePreview.window.tabs", { defaultValue: "Preview tabs" })}
      onKeyDown={(event) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        const nextPath =
          event.key === "Home"
            ? tabs[0].path
            : event.key === "End"
              ? tabs[tabs.length - 1].path
              : stepTab(tabs, activePath, event.key === "ArrowRight" ? 1 : -1);
        if (!nextPath) return;
        void selectByKeyboard(nextPath);
      }}
    >
      {tabs.map((tab) => {
        const selected = tab.path === activePath;
        return (
          <div
            key={tab.path}
            className={cn(
              "group border-border flex max-w-56 min-w-0 shrink-0 items-center border-r",
              selected ? "bg-background" : "hover:bg-accent/60"
            )}
          >
            <button
              type="button"
              role="tab"
              aria-selected={selected}
              tabIndex={selected ? 0 : -1}
              data-path={tab.path}
              title={tab.path}
              className={cn(
                "focus-visible:outline-foreground relative flex h-full min-w-0 items-center px-3 text-xs focus-visible:outline-2 focus-visible:-outline-offset-2",
                selected ? "text-foreground" : "text-muted-foreground"
              )}
              onClick={() => void onSelect(tab.path)}
            >
              <span className="min-w-0 truncate">{tab.name}</span>
              {selected && (
                <span
                  aria-hidden="true"
                  className="bg-foreground pointer-events-none absolute inset-x-2 bottom-0 h-0.5 rounded-full"
                />
              )}
            </button>
            <button
              type="button"
              aria-label={t("spacePreview.window.closeTab", {
                defaultValue: "Close {{name}}",
                name: tab.name,
              })}
              title={t("spacePreview.window.closeTab", {
                defaultValue: "Close {{name}}",
                name: tab.name,
              })}
              className="hover:bg-accent focus-visible:outline-foreground mr-1 flex size-6 shrink-0 items-center justify-center rounded opacity-60 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:-outline-offset-2"
              onClick={() => void closeByKeyboard(tab.path)}
            >
              <X className="size-3" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
