/**
 * The pan-and-zoom board the workflow is drawn on.
 *
 * Nodes are plain DOM so the text inside them wraps and clamps the way every
 * other block in the app does; the edges between them are one SVG layer behind
 * them, curved so a branch reads as leaving the node above it rather than as a
 * straight line to it.
 */

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent,
} from "react";
import { Bot, Check, Copy, GitFork, Maximize2, Minus, Plus, User } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";
import { formatHistoryTime } from "../claude-chat/format";
import {
  NODE_HEIGHT,
  NODE_WIDTH,
  type WorkflowEdge,
  type WorkflowLayout,
  type WorkflowNode,
} from "./graph";

const MIN_SCALE = 0.2;
const MAX_SCALE = 1.6;
/** Below this a card is an outline, fork mark and selection marker only. */
const FAR_SCALE = 0.6;
/** At or above this every line of the card is shown. */
const FULL_SCALE = 0.95;
const TOOLBAR_RESERVE = 56;

type DetailLevel = "far" | "near" | "full";

function detailLevel(scale: number): DetailLevel {
  if (scale < FAR_SCALE) return "far";
  if (scale < FULL_SCALE) return "near";
  return "full";
}

interface View {
  x: number;
  y: number;
  scale: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

export function WorkflowCanvas({
  layout,
  selectedId,
  onSelect,
  onOpenSession,
}: {
  layout: WorkflowLayout;
  selectedId: string | null;
  onSelect: (node: WorkflowNode | null) => void;
  onOpenSession: (node: WorkflowNode) => void;
}) {
  const { t } = useAppTranslation();
  const board = useRef<HTMLDivElement | null>(null);
  const [view, setView] = useState<View>({ x: 0, y: 0, scale: 1 });
  // Manual zoom/pan is preserved when the container resizes; only the fitted
  // overview follows the board.
  const autoFitRef = useRef(true);
  const drag = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    fromX: number;
    fromY: number;
  } | null>(null);
  const moved = useRef(false);
  const [panning, setPanning] = useState(false);
  const [announcedScale, setAnnouncedScale] = useState<number | null>(null);
  const hintId = useId();

  const fit = useCallback(() => {
    const element = board.current;
    if (!element) return;
    const width = element.clientWidth;
    const height = element.clientHeight;
    if (!width || !height) return;
    const scale = clamp(
      Math.min((width - 64) / layout.width, (height - 64) / layout.height),
      MIN_SCALE,
      MAX_SCALE
    );
    autoFitRef.current = true;
    setView({
      scale,
      x: (width - layout.width * scale) / 2,
      y: Math.max((height - layout.height * scale) / 2, 24),
    });
  }, [layout]);

  // A new graph is a new board: start it fitted rather than wherever the last
  // one was left.
  useEffect(() => {
    fit();
  }, [fit]);

  // Resizing a fitted board re-fits it; a manually zoomed board keeps its view
  // and selection. The detail drawer opening and closing resizes the board.
  useEffect(() => {
    const element = board.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      if (autoFitRef.current) fit();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [fit]);

  // The wheel listener has to be native: React's is passive, so it cannot stop
  // the window from scrolling the page behind the board.
  useEffect(() => {
    const element = board.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      autoFitRef.current = false;
      const rect = element.getBoundingClientRect();
      const pointerX = event.clientX - rect.left;
      const pointerY = event.clientY - rect.top;
      setView((current) => {
        const scale = clamp(
          current.scale * (event.deltaY < 0 ? 1.1 : 1 / 1.1),
          MIN_SCALE,
          MAX_SCALE
        );
        const ratio = scale / current.scale;
        return {
          scale,
          // The point under the cursor stays under the cursor.
          x: pointerX - (pointerX - current.x) * ratio,
          y: pointerY - (pointerY - current.y) * ratio,
        };
      });
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, []);

  const zoom = (factor: number) => {
    const element = board.current;
    const width = element?.clientWidth ?? 0;
    const height = element?.clientHeight ?? 0;
    autoFitRef.current = false;
    setView((current) => {
      const scale = clamp(current.scale * factor, MIN_SCALE, MAX_SCALE);
      const ratio = scale / current.scale;
      // Zoom about the middle of what is on screen.
      return {
        scale,
        x: width / 2 - (width / 2 - current.x) * ratio,
        y: height / 2 - (height / 2 - current.y) * ratio,
      };
    });
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    // A card handles its own clicks; only the empty board pans.
    if ((event.target as HTMLElement).closest("[data-workflow-node]")) return;
    drag.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      fromX: view.x,
      fromY: view.y,
    };
    moved.current = false;
    setPanning(true);
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    const dx = event.clientX - current.startX;
    const dy = event.clientY - current.startY;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
      moved.current = true;
      autoFitRef.current = false;
    }
    setView((value) => ({ ...value, x: current.fromX + dx, y: current.fromY + dy }));
  };

  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointerId !== event.pointerId) return;
    drag.current = null;
    setPanning(false);
    // A click on the board clears the selection; a drag that ended here does not.
    if (!moved.current) onSelect(null);
  };

  // Arrow keys pan the board while focus is inside it, without touching keys
  // used by the rest of the page. Shift pans farther.
  const onBoardKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
    const step = event.shiftKey ? 144 : 56;
    let dx = 0;
    let dy = 0;
    if (event.key === "ArrowLeft") dx = step;
    else if (event.key === "ArrowRight") dx = -step;
    else if (event.key === "ArrowUp") dy = step;
    else if (event.key === "ArrowDown") dy = -step;
    else return;
    event.preventDefault();
    autoFitRef.current = false;
    setView((current) => ({ ...current, x: current.x + dx, y: current.y + dy }));
  };

  // When keyboard focus lands on a card that is outside the visible rectangle,
  // pan just enough to bring it into the safe area, clear of the toolbar.
  const ensureNodeVisible = useCallback(
    (node: WorkflowNode) => {
      const element = board.current;
      if (!element) return;
      const width = element.clientWidth;
      const height = element.clientHeight;
      if (!width || !height) return;
      const { x, y, scale } = view;
      const left = x + node.x * scale;
      const top = y + node.y * scale;
      const right = left + NODE_WIDTH * scale;
      const bottom = top + NODE_HEIGHT * scale;
      const padX = 24;
      const safeTop = 24;
      const safeBottom = Math.max(safeTop, height - 24 - TOOLBAR_RESERVE);
      let dx = 0;
      let dy = 0;
      if (left < padX) dx = padX - left;
      else if (right > width - padX) dx = width - padX - right;
      if (top < safeTop) dy = safeTop - top;
      else if (bottom > safeBottom) dy = safeBottom - bottom;
      if (dx === 0 && dy === 0) return;
      autoFitRef.current = false;
      setView({ x: x + dx, y: y + dy, scale });
    },
    [view]
  );

  // Announce the zoom level once it settles, instead of on every wheel tick.
  useEffect(() => {
    const percent = Math.round(view.scale * 100);
    const timer = window.setTimeout(() => setAnnouncedScale(percent), 350);
    return () => window.clearTimeout(timer);
  }, [view.scale]);

  const atMin = view.scale <= MIN_SCALE + 0.0001;
  const atMax = view.scale >= MAX_SCALE - 0.0001;
  const level = detailLevel(view.scale);

  return (
    <div className="relative h-full w-full overflow-hidden">
      <p id={hintId} className="sr-only">
        {t("claudeWorkflow.canvasHint")}
      </p>
      <div
        ref={board}
        role="region"
        aria-label={t("claudeWorkflow.canvasLabel")}
        aria-describedby={hintId}
        tabIndex={0}
        onKeyDown={onBoardKeyDown}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        className={cn(
          "focus-visible:outline-foreground absolute inset-0 touch-none focus-visible:outline-2 focus-visible:-outline-offset-2",
          panning ? "cursor-grabbing" : "cursor-grab"
        )}
        style={{
          backgroundImage: "radial-gradient(circle, var(--color-border) 1px, transparent 1px)",
          backgroundSize: `${24 * view.scale}px ${24 * view.scale}px`,
          backgroundPosition: `${view.x}px ${view.y}px`,
        }}
      >
        <div
          className="absolute top-0 left-0 origin-top-left"
          style={{
            width: layout.width,
            height: layout.height,
            transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
          }}
        >
          <svg
            aria-hidden
            className="absolute top-0 left-0"
            width={layout.width}
            height={layout.height}
          >
            <defs>
              {[
                ["workflow-arrow", "var(--color-border)"],
                ["workflow-arrow-active", "var(--color-primary)"],
              ].map(([id, color]) => (
                <marker
                  key={id}
                  id={id}
                  viewBox="0 0 10 10"
                  refX="9"
                  refY="5"
                  markerWidth="7"
                  markerHeight="7"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 0 L 10 5 L 0 10 z" fill={color} />
                </marker>
              ))}
            </defs>
            {layout.edges.map((edge) => (
              <Edge key={edge.id} edge={edge} active={touches(edge, selectedId)} />
            ))}
          </svg>

          {layout.nodes.map((node) => (
            <NodeCard
              key={node.id}
              node={node}
              level={level}
              selected={node.id === selectedId}
              onSelect={() => onSelect(node)}
              onOpen={() => onOpenSession(node)}
              onFocusNode={ensureNodeVisible}
            />
          ))}
        </div>
      </div>

      <div
        aria-hidden="true"
        className="text-muted-foreground pointer-events-none absolute top-2 left-2 z-10 text-xs"
      >
        {t("claudeWorkflow.canvasHintShort")}
      </div>

      <TooltipProvider delayDuration={200}>
        <div
          role="group"
          aria-label={t("claudeWorkflow.zoomControls")}
          className="border-border bg-card text-card-foreground absolute right-3 bottom-3 flex items-center gap-1 rounded-lg border p-1 shadow-sm"
        >
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="size-7"
                aria-label={t("claudeWorkflow.zoomOut")}
                title={t("claudeWorkflow.zoomOut")}
                disabled={atMin}
                onClick={() => zoom(1 / 1.2)}
              >
                <Minus className="size-3.5" aria-hidden />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{t("claudeWorkflow.zoomOut")}</TooltipContent>
          </Tooltip>
          <span
            aria-hidden="true"
            className="text-muted-foreground w-12 text-center font-mono text-xs tabular-nums"
          >
            {Math.round(view.scale * 100)}%
          </span>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="size-7"
                aria-label={t("claudeWorkflow.zoomIn")}
                title={t("claudeWorkflow.zoomIn")}
                disabled={atMax}
                onClick={() => zoom(1.2)}
              >
                <Plus className="size-3.5" aria-hidden />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{t("claudeWorkflow.zoomIn")}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="size-7"
                aria-label={t("claudeWorkflow.fit")}
                title={t("claudeWorkflow.fit")}
                onClick={fit}
              >
                <Maximize2 className="size-3.5" aria-hidden />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{t("claudeWorkflow.fit")}</TooltipContent>
          </Tooltip>
        </div>
      </TooltipProvider>
      <span role="status" aria-live="polite" className="sr-only">
        {announcedScale !== null ? t("claudeWorkflow.zoomLevel", { percent: announcedScale }) : ""}
      </span>
    </div>
  );
}

/** True when an edge is an end of the selected turn, so it is drawn as part of
 *  the path the selection is on. */
function touches(edge: WorkflowEdge, selectedId: string | null): boolean {
  return selectedId !== null && (edge.from.id === selectedId || edge.to.id === selectedId);
}

function Edge({ edge, active }: { edge: WorkflowEdge; active: boolean }) {
  const x1 = edge.from.x + NODE_WIDTH / 2;
  const y1 = edge.from.y + NODE_HEIGHT;
  const x2 = edge.to.x + NODE_WIDTH / 2;
  const y2 = edge.to.y;
  const mid = y1 + (y2 - y1) / 2;
  return (
    <path
      d={`M ${x1} ${y1} C ${x1} ${mid}, ${x2} ${mid}, ${x2} ${y2}`}
      fill="none"
      strokeWidth={2}
      className={cn("stroke-border", active && "stroke-primary")}
      markerEnd={active ? "url(#workflow-arrow-active)" : "url(#workflow-arrow)"}
    />
  );
}

/**
 * One turn: what was asked, and the last thing the CLI said in it.
 *
 * The card is one fixed box — the canvas lays it out on a grid, so it cannot
 * grow — and the whole text is in the details panel beside the board. At far
 * zoom the card drops its text and keeps only its outline, fork mark and
 * selection marker; the details panel still reads the full turn.
 */
function NodeCard({
  node,
  level,
  selected,
  onSelect,
  onOpen,
  onFocusNode,
}: {
  node: WorkflowNode;
  level: DetailLevel;
  selected: boolean;
  onSelect: () => void;
  onOpen: () => void;
  onFocusNode: (node: WorkflowNode) => void;
}) {
  const { t } = useAppTranslation();
  // The conversation whose line opens here — a clone, drawn beside the one it
  // was copied from. Only the trunk has no caption.
  const line = node.lineStart;
  // The branch that opens here is what the turn is "for"; the ones forked from
  // it are only a count, so a long title has something to give way to.
  const label = node.branchOf[0]?.title ?? "";
  const forks = node.branchOf.length > 0 ? 0 : node.branches.length;
  const question = node.question || t("claudeWorkflow.noQuestion");
  const answer = node.answer || t("claudeWorkflow.noReply");
  const ariaLabel = `${t("claudeWorkflow.you")}: ${question}. ${t("claudeWorkflow.claude")}: ${answer}`;
  const focusOutline =
    "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground";
  const onFocus = () => onFocusNode(node);

  // A copy nothing has been typed into yet: there is no turn to show, but the
  // branch it opens has to be visible, so the card is the branch and nothing else.
  if (node.empty) {
    return (
      <button
        type="button"
        data-workflow-node
        data-workflow-node-id={node.id}
        aria-pressed={selected}
        aria-label={`${t("claudeWorkflow.emptyFork")}: ${label}`}
        title={label}
        onClick={onSelect}
        onDoubleClick={onOpen}
        onFocus={onFocus}
        style={{ left: node.x, top: node.y, width: NODE_WIDTH, height: NODE_HEIGHT }}
        className={cn(
          "bg-card absolute flex cursor-pointer flex-col items-center justify-center gap-1.5 overflow-hidden rounded-xl border border-dashed p-3 text-center shadow-sm transition-colors",
          selected
            ? "border-primary ring-primary/30 ring-2"
            : "border-primary/50 hover:border-primary",
          focusOutline
        )}
      >
        {selected && (
          <span
            aria-hidden="true"
            className="bg-primary text-primary-foreground absolute top-2 right-2 flex size-4 items-center justify-center rounded-full"
          >
            <Check className="size-3" strokeWidth={3} />
          </span>
        )}
        <GitFork className="text-primary size-4 shrink-0" aria-hidden />
        {level !== "far" && (
          <>
            <span className="line-clamp-2 text-xs font-medium">{label}</span>
            {level === "full" && (
              <span className="text-muted-foreground text-xs">{t("claudeWorkflow.emptyFork")}</span>
            )}
          </>
        )}
      </button>
    );
  }

  return (
    <button
      type="button"
      data-workflow-node
      data-workflow-node-id={node.id}
      aria-pressed={selected}
      aria-label={ariaLabel}
      title={node.question || node.answer}
      onClick={onSelect}
      onDoubleClick={onOpen}
      onFocus={onFocus}
      style={{ left: node.x, top: node.y, width: NODE_WIDTH, height: NODE_HEIGHT }}
      className={cn(
        "bg-card absolute flex cursor-pointer flex-col overflow-hidden rounded-xl border p-3 text-left shadow-sm transition-colors",
        selected
          ? "border-primary ring-primary/30 ring-2"
          : "border-border hover:border-primary/40",
        !selected && label && "border-primary/40",
        focusOutline
      )}
    >
      {level === "far" ? (
        <span className="flex h-full w-full items-center justify-center">
          {(label || forks > 0 || line) && (
            <GitFork className="text-muted-foreground size-4" aria-hidden />
          )}
          {selected && (
            <span
              aria-hidden="true"
              className="bg-primary text-primary-foreground absolute top-2 right-2 flex size-4 items-center justify-center rounded-full"
            >
              <Check className="size-3" strokeWidth={3} />
            </span>
          )}
        </span>
      ) : (
        <>
          {line && (
            <div className="border-border bg-muted/50 -mx-3 -mt-3 mb-2 flex shrink-0 items-center gap-1.5 border-b px-3 py-1">
              <Copy className="text-muted-foreground size-3 shrink-0" aria-hidden />
              <span className="min-w-0 truncate text-[10px] font-medium" title={line.title}>
                {line.title}
              </span>
            </div>
          )}

          <div className="flex shrink-0 items-center gap-1.5">
            <User className="text-primary size-3.5 shrink-0" aria-hidden />
            <span className="text-[11px] font-medium">{t("claudeWorkflow.you")}</span>
            {node.timestamp && (
              <span className="text-muted-foreground font-mono text-[10px] tabular-nums">
                {formatHistoryTime(Date.parse(node.timestamp))}
              </span>
            )}
            {label || forks > 0 ? (
              <Badge
                variant="secondary"
                className="ml-auto max-w-28 gap-1 px-1.5 py-0 text-[10px] font-normal"
                title={label || undefined}
              >
                <GitFork className="size-2.5 shrink-0" aria-hidden />
                <span className="truncate">
                  {label || t("claudeWorkflow.branches", { count: forks })}
                </span>
              </Badge>
            ) : (
              <span className="ml-auto" />
            )}
            <span className="flex size-4 shrink-0 items-center justify-center" aria-hidden="true">
              {selected && <Check className="size-3.5" />}
            </span>
          </div>

          <p
            className={cn(
              "mt-1 shrink-0 text-xs leading-[1.4] break-words whitespace-pre-wrap",
              level === "full" ? "line-clamp-3" : line ? "line-clamp-1" : "line-clamp-2"
            )}
          >
            {question}
          </p>

          {level === "full" && (
            <>
              <div className="border-border mt-auto flex items-center gap-1.5 border-t pt-1.5">
                <Bot className="text-muted-foreground size-3.5 shrink-0" aria-hidden />
                <span className="text-[11px] font-medium">{t("claudeWorkflow.claude")}</span>
              </div>
              <p
                className="text-muted-foreground mt-1 line-clamp-2 text-[11px] leading-[1.35] break-words whitespace-pre-wrap"
                title={answer}
              >
                {answer}
              </p>
            </>
          )}
        </>
      )}
    </button>
  );
}
