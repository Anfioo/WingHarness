import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { X } from "lucide-react";
import type { LogEntry, LogLevel } from "@/commands/services/frp/types";
import { Button } from "@/components/ui/button";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { formatLogTime } from "@/lib/frp/format";
import { cn } from "@/lib/utils";

/** Fixed row height so the visible window is plain arithmetic, no dependency. */
export const VIRTUAL_LOG_ROW_HEIGHT = 22;

const OVERSCAN_ROWS = 8;
const BOTTOM_THRESHOLD_PX = 24;
/** Narrow windows scroll the table instead of crushing the message column. */
const LIST_MIN_WIDTH = "42rem";

const LEVEL_TONES: Record<LogLevel, string> = {
  trace: "text-muted-foreground",
  debug: "text-muted-foreground",
  info: "text-foreground",
  warn: "text-amber-600 dark:text-amber-400",
  error: "text-red-600 dark:text-red-400",
};

export type VirtualLogListProps = {
  entries: LogEntry[];
  /** Display name per profile id; unknown ids fall back to the raw id. */
  profileNames: Record<string, string>;
  followTail: boolean;
  /** Called when scrolling away from or back to the bottom. */
  onFollowTailChange: (followTail: boolean) => void;
  className?: string;
};

/**
 * Windowed log view: only the rows near the viewport are mounted. The list
 * never grows its DOM to the buffer size, so a 2,000-line ring stays smooth.
 * The scroll area is focusable; arrow keys move a selected line and Enter or a
 * click opens its full snapshot below the virtual area.
 */
export function VirtualLogList({
  entries,
  profileNames,
  followTail,
  onFollowTailChange,
  className,
}: VirtualLogListProps) {
  const { t } = useAppTranslation();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const detailRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState({ height: 0, scrollTop: 0 });
  const [focusIndex, setFocusIndex] = useState<number | null>(null);
  const [detail, setDetail] = useState<LogEntry | null>(null);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;

    const measure = () =>
      setViewport({ height: element.clientHeight, scrollTop: element.scrollTop });
    measure();

    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // Following the tail means the newest line is always visible.
  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element || !followTail) return;
    element.scrollTop = element.scrollHeight;
    setViewport({ height: element.clientHeight, scrollTop: element.scrollTop });
  }, [entries, followTail, viewport.height]);

  // Keep the keyboard cursor inside the current entry list.
  useEffect(() => {
    setFocusIndex((current) => {
      if (current === null) return null;
      if (entries.length === 0) return null;
      return Math.min(current, entries.length - 1);
    });
  }, [entries.length]);

  const handleScroll = () => {
    const element = scrollRef.current;
    if (!element) return;

    const scrollTop = element.scrollTop;
    setViewport({ height: element.clientHeight, scrollTop });

    const distanceToBottom = element.scrollHeight - scrollTop - element.clientHeight;
    if (followTail && distanceToBottom > BOTTOM_THRESHOLD_PX) {
      onFollowTailChange(false);
    } else if (!followTail && distanceToBottom <= BOTTOM_THRESHOLD_PX) {
      onFollowTailChange(true);
    }
  };

  const ensureVisible = (index: number) => {
    const element = scrollRef.current;
    if (!element || index < 0) return;
    const top = index * VIRTUAL_LOG_ROW_HEIGHT;
    const bottom = top + VIRTUAL_LOG_ROW_HEIGHT;
    if (top < element.scrollTop) element.scrollTop = top;
    else if (bottom > element.scrollTop + element.clientHeight) {
      element.scrollTop = bottom - element.clientHeight;
    }
  };

  const moveFocus = (next: number | null) => {
    if (next === null || entries.length === 0) return;
    const clamped = Math.max(0, Math.min(entries.length - 1, next));
    setFocusIndex(clamped);
    ensureVisible(clamped);
    scrollRef.current?.focus();
  };

  const openDetail = (entry: LogEntry, index: number) => {
    setFocusIndex(index);
    setDetail(entry);
    requestAnimationFrame(() => detailRef.current?.focus());
  };

  const closeDetail = () => {
    setDetail(null);
    scrollRef.current?.focus();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (detail) return;
    const page = Math.max(1, Math.floor(viewport.height / VIRTUAL_LOG_ROW_HEIGHT) - 1);
    const current = focusIndex ?? entries.length - 1;
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        moveFocus(current + 1);
        break;
      case "ArrowUp":
        event.preventDefault();
        moveFocus(current - 1);
        break;
      case "PageDown":
        event.preventDefault();
        moveFocus(current + page);
        break;
      case "PageUp":
        event.preventDefault();
        moveFocus(current - page);
        break;
      case "Home":
        event.preventDefault();
        moveFocus(0);
        break;
      case "End":
        event.preventDefault();
        moveFocus(entries.length - 1);
        break;
      case "Enter":
        if (focusIndex !== null && entries[focusIndex]) {
          event.preventDefault();
          openDetail(entries[focusIndex], focusIndex);
        }
        break;
      default:
        break;
    }
  };

  const total = entries.length;
  const windowRows = Math.ceil(viewport.height / VIRTUAL_LOG_ROW_HEIGHT) + OVERSCAN_ROWS * 2;
  const first = Math.max(
    0,
    Math.min(total, Math.floor(viewport.scrollTop / VIRTUAL_LOG_ROW_HEIGHT) - OVERSCAN_ROWS)
  );
  const last = Math.min(total, first + windowRows);
  const visible = first < last ? entries.slice(first, last) : [];

  return (
    <div className={cn("flex min-h-0 flex-col gap-2", className)}>
      <div
        ref={scrollRef}
        tabIndex={0}
        role="listbox"
        aria-label={t("frp.logs.title")}
        onScroll={handleScroll}
        onKeyDown={handleKeyDown}
        className="bg-muted/20 focus-visible:outline-foreground min-h-0 flex-1 overflow-auto rounded-lg border font-mono text-xs focus-visible:outline-2 focus-visible:-outline-offset-2"
      >
        <div
          className="relative"
          style={{ height: total * VIRTUAL_LOG_ROW_HEIGHT, minWidth: LIST_MIN_WIDTH }}
        >
          {visible.map((entry, offset) => {
            const index = first + offset;
            const tone = LEVEL_TONES[entry.level];
            const profileName = profileNames[entry.profileId] ?? entry.profileId;
            const focused = index === focusIndex;
            return (
              <div
                key={index}
                role="option"
                aria-selected={focused}
                className={cn(
                  "absolute right-0 left-0 flex items-center gap-2 px-2",
                  focused
                    ? "bg-accent outline-ring outline-1 -outline-offset-1"
                    : "hover:bg-accent/50"
                )}
                style={{ top: index * VIRTUAL_LOG_ROW_HEIGHT, height: VIRTUAL_LOG_ROW_HEIGHT }}
                onClick={() => openDetail(entry, index)}
              >
                <span className="text-muted-foreground w-[88px] shrink-0 tabular-nums">
                  {formatLogTime(entry.timestamp)}
                </span>
                <span
                  className="text-muted-foreground w-[120px] shrink-0 truncate"
                  title={profileName}
                >
                  {profileName}
                </span>
                <span className={cn("w-[52px] shrink-0 font-semibold", tone)}>
                  {t(`frp.logs.level.${entry.level}`)}
                </span>
                <span className="text-foreground min-w-0 flex-1 truncate" title={entry.message}>
                  {entry.message}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {detail && (
        <div
          ref={detailRef}
          tabIndex={-1}
          role="region"
          aria-label={t("frp.logs.detailLabel")}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              closeDetail();
            }
          }}
          className="border-border bg-card focus-visible:outline-foreground shrink-0 rounded-lg border p-2 text-xs focus-visible:outline-2 focus-visible:-outline-offset-2"
        >
          <div className="mb-1 flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="text-muted-foreground tabular-nums">
              {formatLogTime(detail.timestamp)}
            </span>
            <span className="text-foreground min-w-0 font-medium break-all">
              {profileNames[detail.profileId] ?? detail.profileId}
            </span>
            <span className={cn("font-semibold", LEVEL_TONES[detail.level])}>
              {t(`frp.logs.level.${detail.level}`)}
            </span>
            <Button
              size="icon-xs"
              variant="ghost"
              className="ml-auto shrink-0"
              aria-label={t("frp.common.close")}
              title={t("frp.common.close")}
              onClick={closeDetail}
            >
              <X />
            </Button>
          </div>
          <pre className="border-border bg-muted/30 max-h-32 overflow-auto rounded-md border p-2 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap select-text">
            {detail.message}
          </pre>
        </div>
      )}
    </div>
  );
}
