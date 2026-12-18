// The archive console: the selected task's log ring, collapsed to a header at
// the bottom of the page. "Clear view" hides lines locally; the engine's ring
// is untouched, and the next line with a higher sequence number still appears.

import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp, RefreshCw, Terminal, Trash2, TriangleAlert } from "lucide-react";
import type { ArchiveLogLine } from "@/commands";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useArchiveTasks } from "@/hooks/use-archive-tasks";
import { useArchiveUi } from "@/hooks/use-archive-ui";
import { cn } from "@/lib/utils";

const LEVEL_LABEL_KEYS: Record<ArchiveLogLine["level"], string> = {
  info: "archive.console.levels.info",
  success: "archive.console.levels.success",
  error: "archive.console.levels.error",
};

/** Stop following the tail once the view is scrolled further up than this. */
const FOLLOW_THRESHOLD_PX = 24;

export function ArchiveConsolePanel() {
  const { t } = useAppTranslation();
  const { logs, logsLoading, logErrors, tasks, selectedId, loadLogs } = useArchiveTasks();
  const { consoleOpen, setConsoleOpen } = useArchiveUi();
  const [follow, setFollow] = useState(true);
  // The highest sequence number hidden per task; kept local so clearing never
  // touches the engine's own log ring.
  const [clearedAt, setClearedAt] = useState<Record<string, number>>({});
  const scroller = useRef<HTMLDivElement>(null);

  const selected = tasks.find((task) => task.id === selectedId) ?? null;
  const selectedLogs = selectedId ? logs[selectedId] : undefined;
  const logError = selectedId ? (logErrors[selectedId] ?? null) : null;
  const logLoading = selectedId
    ? (logsLoading[selectedId] ?? (selectedLogs === undefined && logError === null))
    : false;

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

  const wasCleared = selectedId !== null && clearedAt[selectedId] !== undefined;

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
          className="hover:bg-accent/40 focus-visible:outline-foreground flex min-w-0 flex-1 items-center gap-2 rounded-md px-1 py-0.5 text-left focus-visible:outline-2 focus-visible:outline-offset-2"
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
          <div className="flex min-w-0 flex-wrap items-center gap-2 sm:shrink-0">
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
          {logLoading ? (
            <p className="text-muted-foreground italic">{t("archive.console.loading")}</p>
          ) : logError ? (
            <div className="text-foreground flex flex-wrap items-center gap-2" role="alert">
              <TriangleAlert aria-hidden="true" className="size-4 shrink-0" />
              <span className="min-w-0 flex-1 break-words">{t(logError)}</span>
              {selectedId && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={logLoading}
                  onClick={() => void loadLogs(selectedId)}
                >
                  <RefreshCw />
                  {t("archive.tasks.retry")}
                </Button>
              )}
            </div>
          ) : lines.length === 0 ? (
            <p className="text-muted-foreground italic">
              {wasCleared ? t("archive.console.cleared") : t("archive.console.empty")}
            </p>
          ) : (
            lines.map((line) => (
              <p key={`${line.taskId}-${line.seq}`} className="flex gap-2 py-0.5">
                <span className="text-muted-foreground shrink-0">
                  {new Date(line.atMs).toLocaleTimeString(undefined, { hour12: false })}
                </span>
                <span
                  className={cn(
                    "text-foreground w-10 shrink-0",
                    line.level === "error" && "font-semibold"
                  )}
                >
                  {t(LEVEL_LABEL_KEYS[line.level])}
                </span>
                <span className="text-foreground min-w-0 flex-1 break-all">{line.message}</span>
              </p>
            ))
          )}
        </div>
      )}
    </section>
  );
}
