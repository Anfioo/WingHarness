import {
  createContext,
  memo,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { DiffLine, FileDiff } from "@/lib/git-core";
import { MAX_RENDERED_LINE, clipRenderedLine, wordDiff, type WordSegment } from "@/lib/git-core";
import { cn } from "@/lib/utils";
import {
  embeddedDiffLanguages,
  highlightLineState,
  supportsBlockComments,
} from "@/lib/git-core/highlight";
import i18n from "@/i18n";

const WRAP_LINE_LIMIT = 3000;

export function wrapUnavailable(diff: FileDiff): boolean {
  let total = 0;
  for (const hunk of diff.hunks) {
    total += hunk.lines.length;
    if (total > WRAP_LINE_LIMIT) return true;
  }
  return false;
}

export { pairHunkLines, type LinePair } from "@/lib/git-core";

const COMMENT_STATE_LINE_CAP = 8000;
const commentStates = new WeakMap<DiffLine, boolean>();
const lineLanguages = new WeakMap<DiffLine, string>();
const preparedDiffs = new WeakMap<FileDiff, string | null>();

export const lineLanguage = (line: DiffLine, language: string | null): string | null =>
  lineLanguages.get(line) ?? language;

export function prepareLineStates(diff: FileDiff, language: string | null): void {
  if (preparedDiffs.get(diff) === language) return;
  preparedDiffs.set(diff, language);
  let total = 0;
  for (const hunk of diff.hunks) total += hunk.lines.length;
  if (total > COMMENT_STATE_LINE_CAP) return;
  const overrides = embeddedDiffLanguages(diff.hunks, language);
  if (overrides) for (const [line, lang] of overrides) lineLanguages.set(line, lang);
  if (!supportsBlockComments(language) && !overrides) return;
  for (const hunk of diff.hunks) {
    let oldState = false;
    let newState = false;
    let previous = language;
    for (const line of hunk.lines) {
      const lang = lineLanguage(line, language);
      if (lang !== previous) {
        oldState = false;
        newState = false;
        previous = lang;
      }
      if (line.kind === "deletion") {
        commentStates.set(line, oldState);
        oldState = highlightLineState(line.content, lang, oldState).endsInComment;
      } else if (line.kind === "addition") {
        commentStates.set(line, newState);
        newState = highlightLineState(line.content, lang, newState).endsInComment;
      } else {
        commentStates.set(line, newState);
        const endsNew: boolean = highlightLineState(line.content, lang, newState).endsInComment;
        const endsOld: boolean =
          oldState === newState
            ? endsNew
            : highlightLineState(line.content, lang, oldState).endsInComment;
        newState = endsNew;
        oldState = endsOld;
      }
    }
  }
}

export const startsInComment = (line: DiffLine): boolean => commentStates.get(line) ?? false;

export interface DiffLabels {
  moreCharacters: (hidden: number) => string;
  clippedLineTitle: (shown: number) => string;
}

const defaultLabels: DiffLabels = {
  moreCharacters: (hidden) =>
    i18n.t("gitRepo.diff.labels.moreCharacters", { hidden: hidden.toLocaleString() }),
  clippedLineTitle: (shown) =>
    i18n.t("gitRepo.diff.labels.clippedLineTitle", { shown: shown.toLocaleString() }),
};

export const DiffLabelsContext = createContext<DiffLabels>(defaultLabels);

function segmentsToHtml(
  segments: WordSegment[],
  language: string | null,
  side: "old" | "new",
  inComment: boolean
): string {
  let state = inComment;
  return segments
    .map((seg) => {
      const highlighted = highlightLineState(seg.text, language, state);
      state = highlighted.endsInComment;
      if (seg.kind === "equal") return highlighted.html;
      const cls = side === "old" ? "bg-diff-del/40 rounded-sm" : "bg-diff-add/40 rounded-sm";
      return `<span class="${cls}">${highlighted.html}</span>`;
    })
    .join("");
}

export const CodeLine = memo(function CodeLine({
  line,
  pair,
  language,
  useWordDiff,
  side,
  wrap,
}: {
  line: DiffLine;
  pair?: DiffLine | null;
  language: string | null;
  useWordDiff: boolean;
  side: "old" | "new";
  wrap: boolean;
}) {
  const labels = useContext(DiffLabelsContext);

  const html = useMemo(() => {
    const inComment = startsInComment(line);
    const lang = lineLanguage(line, language);
    const clipped = clipRenderedLine(line.content);
    const pairWithinCap = !!pair && pair.content.length <= MAX_RENDERED_LINE;
    if (
      useWordDiff &&
      pair &&
      pairWithinCap &&
      clipped.hidden === 0 &&
      line.kind !== "context" &&
      pair.content !== line.content
    ) {
      const diff =
        side === "old"
          ? wordDiff(line.content, pair.content)
          : wordDiff(pair.content, line.content);
      return segmentsToHtml(side === "old" ? diff.old : diff.new, lang, side, inComment);
    }
    if (clipped.hidden === 0) return highlightLineState(clipped.text, lang, inComment).html;
    const body = highlightLineState(clipped.text, null, false).html;
    return `${body}<span class="ml-2 rounded-sm bg-muted px-1.5 text-muted-foreground" title="${labels.clippedLineTitle(MAX_RENDERED_LINE)}">${labels.moreCharacters(clipped.hidden)}</span>`;
  }, [line, pair, language, useWordDiff, side, labels]);

  return (
    <span
      className={cn(
        "font-mono text-xs leading-5 [font-variant-ligatures:none]",
        wrap ? "break-all whitespace-pre-wrap" : "whitespace-pre"
      )}
      dangerouslySetInnerHTML={{ __html: html || " " }}
    />
  );
});

export interface SearchRange {
  start: number;
  end: number;
  current: boolean;
}

export type SearchRanges = Map<DiffLine, SearchRange[]>;

function rangeRect(
  container: HTMLElement,
  start: number,
  end: number
): { left: number; width: number; top: number; height: number } | null {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let offset = 0;
  let startNode: Text | null = null;
  let startOffset = 0;
  let endNode: Text | null = null;
  let endOffset = 0;
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const next = offset + node.length;
    if (!startNode && start < next) {
      startNode = node;
      startOffset = start - offset;
    }
    if (startNode && end <= next) {
      endNode = node;
      endOffset = end - offset;
      break;
    }
    offset = next;
  }
  if (!startNode || !endNode) return null;
  const range = document.createRange();
  range.setStart(startNode, Math.max(0, startOffset));
  range.setEnd(endNode, Math.max(0, endOffset));
  const rect = range.getBoundingClientRect();
  const base = container.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return null;
  return {
    left: rect.left - base.left,
    width: rect.width,
    top: rect.top - base.top,
    height: rect.height,
  };
}

interface SearchMarkRect {
  left: number;
  width: number;
  top: number;
  height: number;
  current: boolean;
}

/**
 * Wraps one rendered diff line and paints its search hits with the same range
 * geometry in both wrapped and virtual views. Each hit gets its own mark so a
 * line with several matches can tell the current one apart.
 */
export function SearchMarks({
  line,
  search,
  className,
  children,
}: {
  line: DiffLine | null;
  search?: SearchRanges;
  className?: string;
  children: ReactNode;
}) {
  const ranges = line ? search?.get(line) : undefined;
  const ref = useRef<HTMLDivElement>(null);
  const [marks, setMarks] = useState<SearchMarkRect[]>([]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!ranges || ranges.length === 0) {
      setMarks((prev) => (prev.length > 0 ? [] : prev));
      return;
    }
    const measure = () => {
      const out: SearchMarkRect[] = [];
      for (const range of ranges) {
        const rect = rangeRect(el, range.start, range.end);
        if (rect) out.push({ ...rect, current: range.current });
      }
      setMarks(out);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ranges, line]);

  return (
    <div ref={ref} className={cn("relative", className)}>
      {marks.map((mark, index) => (
        <span
          key={index}
          data-search-mark={mark.current ? "current" : "match"}
          className={cn(
            "pointer-events-none absolute z-[1] rounded-sm",
            mark.current
              ? "bg-primary/35 ring-primary border-primary border-b-2 ring-1 ring-inset"
              : "bg-primary/20"
          )}
          style={{
            left: mark.left,
            width: Math.max(3, mark.width),
            top: mark.top,
            height: mark.height,
          }}
        />
      ))}
      {children}
    </div>
  );
}

export function lineBg(kind: DiffLine["kind"]): string {
  if (kind === "addition") return "bg-diff-add/15";
  if (kind === "deletion") return "bg-diff-del/15";
  return "";
}

export function gutter(no: number | null): string {
  return no === null ? "" : String(no);
}
