import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pause, Play, RefreshCw, ScrollText, Search, X } from "lucide-react";
import { clashLogs, type ClashLogLine } from "@/commands";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";
import { Empty, IconButton, Loading, Segmented, StaleNote, errorText } from "./shared";

/** The core writes continuously while it runs, so a second is the useful pace. */
const POLL_MS = 1000;
const LIMIT = 300;
/** Within this distance of the end, new lines pull the list along. */
const STICK_PX = 24;

type LevelFilter = "all" | "debug" | "info" | "warning" | "error";

/** Picking a level keeps it and everything worse, as the core's own levels nest. */
const RANKS: Record<string, number> = { debug: 0, info: 1, warning: 2, error: 3, fatal: 4 };

export function LogsTab() {
  const { t } = useAppTranslation();

  const [lines, setLines] = useState<ClashLogLine[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [level, setLevel] = useState<LevelFilter>("all");
  const [query, setQuery] = useState("");
  const [paused, setPaused] = useState(false);
  const mounted = useRef(true);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const stick = useRef(true);

  const load = useCallback(async () => {
    try {
      const view = await clashLogs(LIMIT);
      if (!mounted.current) return;
      setLines(view.lines);
      setError(null);
      setUpdatedAt(Date.now());
    } catch (cause) {
      if (!mounted.current) return;
      // Keep the last lines on screen and flag them as stale.
      setError(errorText(cause));
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void load();
    if (paused) {
      return () => {
        mounted.current = false;
      };
    }
    const timer = window.setInterval(() => void load(), POLL_MS);
    return () => {
      mounted.current = false;
      window.clearInterval(timer);
    };
  }, [load, paused]);

  const visible = useMemo(() => {
    const floor = level === "all" ? 0 : (RANKS[level] ?? 0);
    const needle = query.trim().toLowerCase();
    return (lines ?? []).filter((line) => {
      if (level !== "all" && (RANKS[line.level] ?? 1) < floor) return false;
      return !needle || line.message.toLowerCase().includes(needle);
    });
  }, [level, lines, query]);

  // Following the tail is only useful while the reader is already at it; a
  // reader who scrolled up is reading, so the next line must not yank the view.
  useEffect(() => {
    const element = scrollRef.current;
    if (!element || !stick.current) return;
    element.scrollTop = element.scrollHeight;
  }, [visible]);

  const hasQuery = query.trim().length > 0;
  const filtered = hasQuery || level !== "all";

  return (
    <div className="@container flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-2">
        <div className="relative min-w-0 flex-1 basis-56 @max-[34rem]:basis-full">
          <Search
            aria-hidden="true"
            className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2"
          />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("clash.logs.search")}
            aria-label={t("clash.logs.search")}
            className="h-8 pr-8 pl-8 text-sm"
          />
          {hasQuery && (
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              className="absolute top-1/2 right-1 -translate-y-1/2"
              title={t("clash.actions.clearSearch")}
              aria-label={t("clash.actions.clearSearch")}
              onClick={() => setQuery("")}
            >
              <X aria-hidden="true" className="size-3.5" />
            </Button>
          )}
        </div>
        <Segmented
          label={t("clash.logs.levelLabel")}
          value={level}
          options={[
            { value: "all", label: t("clash.logs.level.all") },
            { value: "debug", label: t("clash.logs.level.debug") },
            { value: "info", label: t("clash.logs.level.info") },
            { value: "warning", label: t("clash.logs.level.warning") },
            { value: "error", label: t("clash.logs.level.error") },
          ]}
          onChange={setLevel}
        />
        {error && lines && <StaleNote updatedAt={updatedAt} error={error} />}
        <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
          {lines === null ? "—" : t("clash.logs.count", { count: visible.length })}
        </span>
        {paused ? (
          <IconButton title={t("clash.logs.resume")} onClick={() => setPaused(false)}>
            <Play aria-hidden="true" className="size-3.5" />
          </IconButton>
        ) : (
          <IconButton title={t("clash.logs.pause")} onClick={() => setPaused(true)}>
            <Pause aria-hidden="true" className="size-3.5" />
          </IconButton>
        )}
        <IconButton title={t("clash.actions.refresh")} onClick={() => void load()}>
          <RefreshCw aria-hidden="true" className="size-3.5" />
        </IconButton>
      </div>

      <div
        ref={scrollRef}
        onScroll={(event) => {
          const element = event.currentTarget;
          stick.current =
            element.scrollHeight - element.scrollTop - element.clientHeight <= STICK_PX;
        }}
        className="min-h-0 flex-1 overflow-auto"
      >
        {error && lines === null ? (
          <Empty
            icon={ScrollText}
            text={error}
            action={
              <Button size="sm" variant="outline" onClick={() => void load()}>
                {t("clash.actions.retry")}
              </Button>
            }
          />
        ) : lines === null ? (
          <Loading text={t("clash.logs.loading")} />
        ) : visible.length === 0 ? (
          <Empty
            icon={ScrollText}
            text={filtered ? t("clash.logs.noMatch") : t("clash.logs.empty")}
            action={
              filtered ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setQuery("");
                    setLevel("all");
                  }}
                >
                  {t("clash.actions.clearFilters")}
                </Button>
              ) : undefined
            }
          />
        ) : (
          <div className="flex flex-col">
            {visible.map((line, index) => (
              <div
                key={`${index}-${line.time}-${line.message.slice(0, 24)}`}
                className="flex items-baseline gap-2 px-3 py-0.5 font-mono text-xs leading-5"
              >
                <span className="text-muted-foreground w-16 shrink-0 tabular-nums">
                  {shortTime(line.time)}
                </span>
                <span className={cn("w-14 shrink-0 uppercase", levelTone(line.level))}>
                  {line.level}
                </span>
                <span className="min-w-0 flex-1 break-all whitespace-pre-wrap">{line.message}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** logrus writes an RFC3339 stamp; the seconds are what a reader scans for. */
function shortTime(time: string): string {
  const match = /(\d{2}:\d{2}:\d{2})/.exec(time);
  return match ? match[1] : "";
}

function levelTone(level: string): string {
  switch (level) {
    case "error":
    case "fatal":
      return "text-red-600 dark:text-red-400";
    case "warning":
      return "text-amber-600 dark:text-amber-400";
    case "debug":
      return "text-muted-foreground";
    default:
      return "text-muted-foreground";
  }
}
