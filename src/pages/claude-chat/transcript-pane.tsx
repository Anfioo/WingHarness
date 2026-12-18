/**
 * The scrollable transcript: the message window, the "load earlier turns"
 * affordance, follow-new-output scrolling, and the anchor rail in the gutter.
 *
 * Opening a long restored session should not dump hundreds of messages on
 * screen, so only the newest `INITIAL_VISIBLE_TURNS` questions are shown at
 * first and the rest are revealed a page at a time from the top, matching the
 * jetbrains-cc-gui client. The cut always lands on a user item, so a turn's tool
 * calls and reply are never split from the question that started them.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, Bot } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAppTranslation } from "@/hooks/use-app-translation";
import type { TranscriptItem } from "@/lib/use-claude/types";
import { cn } from "@/lib/utils";
import { AgentPanel } from "./agent-panel";
import { AnchorRail } from "./anchor-rail";
import { Transcript } from "./transcript";

const INITIAL_VISIBLE_TURNS = 3;
const REVEAL_TURN_PAGE_SIZE = 5;
/** Distance from the bottom that still counts as "following the live output". */
const FOLLOW_THRESHOLD_PX = 32;

export function TranscriptPane({
  items,
  embedded = false,
  live = true,
}: {
  items: TranscriptItem[];
  /** Embedded in another work surface: drop the duplicate card chrome. */
  embedded?: boolean;
  /** A live chat follows new output; a stored session has nothing to follow. */
  live?: boolean;
}) {
  const { t } = useAppTranslation();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [revealedTurns, setRevealedTurns] = useState(0);
  const pinnedRef = useRef(true);
  const [pinned, setPinned] = useState(true);

  const userTurns = useMemo(
    () =>
      items.reduce<number[]>((indexes, item, index) => {
        if (item.kind === "user") indexes.push(index);
        return indexes;
      }, []),
    [items]
  );

  const hiddenTurns = Math.max(0, userTurns.length - INITIAL_VISIBLE_TURNS - revealedTurns);
  const cut = hiddenTurns > 0 ? userTurns[hiddenTurns] : 0;
  const visibleItems = cut > 0 ? items.slice(cut) : items;

  // Pinning to the bottom keeps streaming output in view. Once the reader
  // scrolls away or jumps to an earlier turn, follow pauses until they return.
  // Revealing earlier turns deliberately does not run this: the pane keeps its
  // scroll offset, so the freshly shown messages are the ones that come into sight.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !pinnedRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [items]);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < FOLLOW_THRESHOLD_PX;
    pinnedRef.current = atBottom;
    setPinned(atBottom);
  }, []);

  const pauseFollow = useCallback(() => {
    pinnedRef.current = false;
    setPinned(false);
  }, []);

  const jumpToLatest = useCallback(() => {
    const el = scrollRef.current;
    pinnedRef.current = true;
    setPinned(true);
    // Land immediately: an animated scroll emits intermediate scroll events
    // while output keeps growing, and the at-bottom check would pause follow
    // again before the animation ever reached the bottom.
    if (el) el.scrollTop = el.scrollHeight;
  }, []);

  const showJump = live && !pinned && items.length > 0;

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className={cn(
          "min-h-0 flex-1 overflow-y-auto",
          embedded
            ? "p-4 pl-7"
            : "border-border bg-card text-card-foreground rounded-xl border p-4 pl-7 shadow-sm"
        )}
      >
        {items.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
            <Bot className="text-muted-foreground size-10" aria-hidden />
            <p className="text-muted-foreground text-sm">{t("claudeChat.empty")}</p>
          </div>
        ) : (
          <>
            {hiddenTurns > 0 && (
              <button
                type="button"
                onClick={() => setRevealedTurns((revealed) => revealed + REVEAL_TURN_PAGE_SIZE)}
                className="text-muted-foreground hover:text-foreground focus-visible:outline-foreground mb-4 w-full cursor-pointer rounded-sm py-2 text-center text-[13px] transition-opacity hover:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2"
              >
                {t("claudeChat.loadEarlierTurns", { count: hiddenTurns })}
              </button>
            )}
            <Transcript items={visibleItems} />
          </>
        )}
      </div>
      {showJump && (
        <Button
          variant="outline"
          size="sm"
          className="bg-card absolute right-4 bottom-4 z-20 shadow-sm"
          onClick={jumpToLatest}
        >
          <ArrowDown className="size-4" aria-hidden />
          {t("claudeChat.jumpToLatest")}
        </Button>
      )}
      <AnchorRail items={visibleItems} containerRef={scrollRef} onNavigate={pauseFollow} />
      {/* Indexes the Task cards among the rows rendered above. */}
      <AgentPanel items={visibleItems} containerRef={scrollRef} onNavigate={pauseFollow} />
    </div>
  );
}
