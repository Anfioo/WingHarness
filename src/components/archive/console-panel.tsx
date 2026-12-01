// The archive console: the selected task's log ring, collapsed to a header at
// the bottom of the page. "Clear" hides lines locally; the engine's ring is
// untouched, and the next line with a higher sequence number still appears.

import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Terminal, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useArchiveTasks } from "@/hooks/use-archive-tasks";
import { useArchiveUi } from "@/hooks/use-archive-ui";
import { cn } from "@/lib/utils";

const LEVEL_STYLES = {
  info: "text-foreground",
  success: "text-emerald-600 dark:text-emerald-400",
  error: "text-destructive",
} as const;

/** Stop following the tail once the view is scrolled further up than this. */
const FOLLOW_THRESHOLD_PX = 24;

export function ArchiveConsolePanel() {
  const { t } = useAppTranslation();
  const { logs, tasks, selectedId, loadLogs } = useArchiveTasks();
  const { consoleOpen, setConsoleOpen } = useArchiveUi();
  const [follow, setFollow] = useState(true);
  // The highest sequence number hidden per task; kept local so clearing never
  // touches the engine's own log ring.
  const [clearedAt, setClearedAt] = useState<Record<string, number>>({});
  const scroller = useRef<HTMLDivElement>(null);

  const selected = tasks.find((task) => task.id === selectedId) ?? null;

  useEffect(() => {
    if (!selectedId) return;
    void loadLogs(selectedId);
  }, [selectedId, loadLogs]);

  // A newly selected task starts at its tail instead of the previous scroll
  // position.
  useEffect(() => {
    setFollow(true);
  }, [selectedId]);

  const lines = useMemo(() => {
    if (!selectedId) return [];
    const ring = logs[selectedId] ?? [];
    const floor = clearedAt[selectedId] ?? -1;
    return ring.filter((line) => line.seq > floor).sort((left, right) => left.seq - right.seq);
  }, [logs, selectedId, clearedAt]);

  useEffect(() => {
    if (!consoleOpen || !follow) return;
    const element = scroller.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [consoleOpen, follow, selectedId, lines]);

  const onScroll = () => {
    const element = scroller.current;
    if (!element) return;
    const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
    setFollow(distance <= FOLLOW_THRESHOLD_PX);
  };

  const clearView = () => {
    if (!selectedId) return;
    const last = lines.at(-1);
    if (!last) return;
    setClearedAt((current) => ({ ...current, [selectedId]: last.seq }));
  };

  return (
    <section className="mt-2 min-h-0 shrink-0 overflow-hidden rounded-lg border">
      <div
        className={cn(
          "flex min-w-0 flex-wrap items-center gap-2 px-2 py-1.5",
          consoleOpen && "border-b"
        )}
      >
        <button
          type="button"
          onClick={() => setConsoleOpen(!consoleOpen)}
          aria-expanded={consoleOpen}
          aria-controls="archive-console-lines"
          className="hover:bg-accent/40 flex min-w-0 flex-1 items-center gap-2 rounded-md px-1 py-0.5 text-left"
        >
          {consoleOpen ? (
            <ChevronDown className="size-4 shrink-0" />
          ) : (
            <ChevronUp className="size-4 shrink-0" />
          )}
          <Terminal className="text-muted-foreground size-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate text-sm font-medium">
            {t("archive.console.title")}
          </span>
          {selected && (
            <span
              className="text-muted-foreground max-w-full min-w-0 truncate text-xs"
              title={selected.label}
            >
              {selected.label}
            </span>
          )}
        </button>
        {consoleOpen && (
          <div className="flex max-w-full min-w-0 flex-wrap items-center gap-2 sm:shrink-0">
            <div className="text-muted-foreground flex items-center gap-1.5 text-xs">
              <Switch
                checked={follow}
                onCheckedChange={setFollow}
                aria-label={t("archive.console.follow")}
              />
              <span>{t("archive.console.follow")}</span>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={lines.length === 0}
              onClick={clearView}
            >
              <Trash2 />
              {t("archive.console.clear")}
            </Button>
          </div>
        )}
      </div>
      {consoleOpen && (
        <div
          id="archive-console-lines"
          ref={scroller}
          onScroll={onScroll}
          className="bg-muted/30 max-h-[min(12rem,30vh)] min-h-0 overflow-y-auto px-3 py-2 font-mono text-xs"
        >
          {lines.length === 0 ? (
            <p className="text-muted-foreground italic">{t("archive.console.empty")}</p>
          ) : (
            lines.map((line) => (
              <p key={`${line.taskId}-${line.seq}`} className="flex gap-2 py-0.5">
                <span className="text-muted-foreground shrink-0">
                  {new Date(line.atMs).toLocaleTimeString(undefined, { hour12: false })}
                </span>
                <span className={cn("break-all", LEVEL_STYLES[line.level])}>{line.message}</span>
              </p>
            ))
          )}
        </div>
      )}
    </section>
  );
}
