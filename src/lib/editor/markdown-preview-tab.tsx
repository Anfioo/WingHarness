import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { extractHeadings } from "@/features/md-editor/outline/extract";
import { OutlinePanel } from "@/features/md-editor/outline/outline";
import { PreviewPane } from "@/features/md-editor/preview/pane";
import { isDocumentTooLarge, renderMarkdown } from "@/features/md-editor/preview/render";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";
import { useMarkdownPreviewDocs } from "./markdown-preview-docs";

/** Typing settles before the document is rendered again. */
const RENDER_DEBOUNCE_MS = 150;
/** Reading measure, matching the Markdown editor's default content width. */
const CONTENT_MAX_WIDTH = 860;
/** How close to the top edge a heading counts as the one being read. */
const ACTIVE_HEADING_OFFSET = 24;
/** Below this panel width the outline moves into a popover instead of a column. */
const COMPACT_BREAKPOINT = 560;

/**
 * A Markdown file's reading tab: the document outline beside the rendered text.
 *
 * The renderer is the Markdown editor's own (`renderMarkdown` + `PreviewPane`),
 * so this needs no network: marked, KaTeX, highlight.js and Mermaid all ship with
 * the app. The source comes from the preview extension's store, which follows the
 * workbench document as it is edited.
 */
export default function MarkdownPreviewTab({
  path,
  root,
}: {
  /** The document's path as codelet spells it, `/`-rooted. */
  path: string;
  /** Absolute directory the path is relative to; images resolve against it. */
  root: string;
}) {
  const { t } = useAppTranslation();
  const live = useMarkdownPreviewDocs((state) => state.docs[path] ?? "");
  const [settled, setSettled] = useState<{ path: string; value: string }>({
    path,
    value: live,
  });
  // A path switch shows the new document's current text right away; only edits
  // to the same document wait for the debounce.
  const source = settled.path === path ? settled.value : live;
  // `renderMarkdown` tags relative images with an absolute path for `assets.ts`,
  // which reads it through the backend — so the document needs its absolute path.
  const docPath = useMemo(() => joinRoot(root, path), [root, path]);

  const tooLarge = useMemo(() => isDocumentTooLarge(source), [source]);
  const html = useMemo(
    () => (tooLarge ? "" : renderMarkdown(source, { docPath })),
    [source, docPath, tooLarge]
  );
  const headings = useMemo(() => extractHeadings(source), [source]);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const [panelWidth, setPanelWidth] = useState<number | null>(null);
  const compact = panelWidth !== null && panelWidth < COMPACT_BREAKPOINT;

  const [outlineVisible, setOutlineVisible] = useState(true);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const outlineTriggerRef = useRef<HTMLButtonElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);

  // Measure the reading panel itself, since the workbench iframe is clipped to
  // the panel's real rectangle and the window width says nothing about it.
  useLayoutEffect(() => {
    const rootElement = rootRef.current;
    if (!rootElement) return;
    const measure = () => setPanelWidth(rootElement.getBoundingClientRect().width);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(rootElement);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!compact) setOutlineOpen(false);
  }, [compact]);

  useEffect(() => {
    if (settled.path !== path) {
      setSettled({ path, value: live });
      return;
    }
    if (settled.value === live) return;
    const timer = window.setTimeout(() => setSettled({ path, value: live }), RENDER_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [path, live, settled]);

  useEffect(() => {
    const container = scrollRef.current;
    if (!container) return;
    container.scrollTop = 0;
    setActiveId(null);
  }, [path]);

  // The heading the reader is under, from the headings' own positions. The
  // rendered blocks carry source-line anchors, but the outline works in ids.
  useEffect(() => {
    const container = scrollRef.current;
    if (!container) return;

    const update = () => {
      const top = container.getBoundingClientRect().top;
      let current: string | null = null;
      for (const heading of Array.from(
        container.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6")
      )) {
        if (heading.getBoundingClientRect().top - top > ACTIVE_HEADING_OFFSET) break;
        current = heading.id;
      }
      setActiveId(current);
    };

    update();
    container.addEventListener("scroll", update, { passive: true });
    return () => container.removeEventListener("scroll", update);
  }, [html, path]);

  const jump = (_line: number, id: string) => {
    const container = scrollRef.current;
    const heading = container?.querySelector<HTMLElement>(`[id="${CSS.escape(id)}"]`);
    heading?.scrollIntoView({ block: "start" });
  };

  const hasOutline = headings.length > 0;
  const showAside = !compact && hasOutline && outlineVisible;
  const outlineLabel = compact
    ? t("mdEditor.outline.title")
    : outlineVisible
      ? t("mdEditor.outline.hide")
      : t("mdEditor.outline.show");
  const triggerExpanded = compact ? outlineOpen : hasOutline && outlineVisible;

  return (
    <div ref={rootRef} className="flex h-full min-h-0 flex-col">
      <div className="flex h-8 shrink-0 items-center border-b px-2">
        {compact ? (
          <Popover open={outlineOpen} onOpenChange={setOutlineOpen}>
            <PopoverTrigger asChild>
              <Button
                ref={outlineTriggerRef}
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={t("mdEditor.outline.title")}
                title={outlineLabel}
                aria-expanded={outlineOpen}
                disabled={!hasOutline}
                className="text-muted-foreground hover:text-foreground focus-visible:outline-foreground size-7 focus-visible:outline-2 focus-visible:-outline-offset-2"
              >
                {outlineOpen ? (
                  <PanelLeftClose className="size-4" />
                ) : (
                  <PanelLeftOpen className="size-4" />
                )}
              </Button>
            </PopoverTrigger>
            <PopoverContent
              align="start"
              sideOffset={6}
              className="w-64 max-w-[calc(100vw-2rem)] p-0"
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                outlineTriggerRef.current?.focus();
              }}
            >
              <OutlinePanel
                headings={headings}
                activeId={activeId}
                onJump={(line, id) => {
                  jump(line, id);
                  setOutlineOpen(false);
                  window.requestAnimationFrame(() => outlineTriggerRef.current?.focus());
                }}
                className="h-auto max-h-[min(60vh,24rem)]"
              />
            </PopoverContent>
          </Popover>
        ) : (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={outlineLabel}
            title={outlineLabel}
            aria-expanded={triggerExpanded}
            disabled={!hasOutline}
            onClick={() => setOutlineVisible((visible) => !visible)}
            className="text-muted-foreground hover:text-foreground focus-visible:outline-foreground size-7 focus-visible:outline-2 focus-visible:-outline-offset-2"
          >
            {outlineVisible && hasOutline ? (
              <PanelLeftClose className="size-4" />
            ) : (
              <PanelLeftOpen className="size-4" />
            )}
          </Button>
        )}
      </div>

      <div className="flex min-h-0 flex-1">
        {showAside ? (
          <aside className="border-border w-56 shrink-0 overflow-hidden border-r">
            <OutlinePanel headings={headings} activeId={activeId} onJump={jump} />
          </aside>
        ) : null}
        <div className="relative min-h-0 min-w-0 flex-1">
          <div ref={scrollRef} className="h-full overflow-auto">
            <div
              className={cn("mx-auto py-6", compact ? "px-3" : "px-8")}
              style={{ maxWidth: CONTENT_MAX_WIDTH }}
            >
              <PreviewPane html={html} docPath={docPath} tooLarge={tooLarge} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** `C:\notes` + `/a/b.md` → `C:\notes/a/b.md`, which both the renderer and the backend accept. */
function joinRoot(root: string, path: string): string {
  if (!root) return path;
  const base = root.replace(/[\\/]+$/, "");
  const relative = path.replace(/^\/+/, "");
  return `${base}/${relative}`;
}
