import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Copy, RefreshCw, Search, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { logClear, logQuery, logStats, type AppLogEntry, type AppLogStats } from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";

const PAGE_SIZE = 100;
const LEVEL_COLORS: Record<string, string> = {
  ERROR: "text-red-500 bg-red-500/10 border-red-500/30",
  WARN: "text-amber-500 bg-amber-500/10 border-amber-500/30",
  INFO: "text-sky-500 bg-sky-500/10 border-sky-500/30",
  DEBUG: "text-muted-foreground bg-muted/50 border-border",
  TRACE: "text-muted-foreground bg-muted/50 border-border",
};
const LEVEL_TEXT: Record<string, string> = {
  ERROR: "text-red-500",
  WARN: "text-amber-500",
  INFO: "text-sky-500",
  DEBUG: "text-foreground/80",
  TRACE: "text-muted-foreground",
};

/** Split a message around the keyword so matches stand out in the row. */
function highlight(text: string, keyword: string) {
  const needle = keyword.trim();
  if (!needle) return text;
  const lower = text.toLowerCase();
  const target = needle.toLowerCase();
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  for (;;) {
    const at = lower.indexOf(target, cursor);
    if (at < 0) break;
    if (at > cursor) parts.push(text.slice(cursor, at));
    parts.push(
      <mark key={at} className="text-foreground rounded-sm bg-amber-400/30">
        {text.slice(at, at + target.length)}
      </mark>
    );
    cursor = at + target.length;
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return parts;
}

/** Searchable, level-colored log browser backed by `logs/logs.db`. */
export function LogViewer() {
  const { t } = useAppTranslation();
  const [levels, setLevels] = useState<string[]>([]);
  const [source, setSource] = useState("all");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [target, setTarget] = useState("");
  const [keyword, setKeyword] = useState("");
  const [order, setOrder] = useState<"desc" | "asc">("desc");

  const [entries, setEntries] = useState<AppLogEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [stats, setStats] = useState<AppLogStats | null>(null);
  const [loading, setLoading] = useState(false);
  const [expanded, setExpanded] = useState<number | null>(null);
  const requestId = useRef(0);

  const queryKey = useMemo(
    () => ({ levels, source, dateFrom, dateTo, target, keyword, order }),
    [levels, source, dateFrom, dateTo, target, keyword, order]
  );

  const fetchEntries = useCallback(
    async (nextOffset: number, append: boolean) => {
      const id = ++requestId.current;
      setLoading(true);
      try {
        const page = await logQuery({
          levels,
          sources: source === "all" ? [] : [source],
          dateFrom: dateFrom || undefined,
          dateTo: dateTo || undefined,
          target: target.trim() || undefined,
          keyword: keyword.trim() || undefined,
          order,
          limit: PAGE_SIZE,
          offset: nextOffset,
        });
        if (id !== requestId.current) return;
        setEntries((current) => (append ? [...current, ...page.entries] : page.entries));
        setTotal(page.total);
        setOffset(nextOffset + page.entries.length);
      } catch (error) {
        console.error("Failed to query log entries:", error);
        toast.error(t("settings.system.logQueryFailed"));
      } finally {
        if (id === requestId.current) setLoading(false);
      }
    },
    [levels, source, dateFrom, dateTo, target, keyword, order, t]
  );

  // Debounce text inputs so typing does not fire a query per keystroke.
  const [debounced, setDebounced] = useState(queryKey);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(queryKey), 250);
    return () => window.clearTimeout(timer);
  }, [queryKey]);

  const refresh = useCallback(async () => {
    setExpanded(null);
    await Promise.all([
      fetchEntries(0, false),
      logStats()
        .then(setStats)
        .catch(() => {}),
    ]);
  }, [fetchEntries]);

  useEffect(() => {
    void refresh();
  }, [debounced, refresh]);

  const toggleLevel = (level: string) => {
    setLevels((current) =>
      current.includes(level) ? current.filter((item) => item !== level) : [...current, level]
    );
  };

  const clear = async () => {
    try {
      await logClear();
      toast.success(t("settings.system.logCleared"));
      await refresh();
    } catch (error) {
      console.error("Failed to clear log entries:", error);
      toast.error(t("settings.system.logClearFailed"));
    }
  };

  const copyEntry = async (entry: AppLogEntry) => {
    const text = `${entry.timestamp} [${entry.level}] [${entry.source}] ${entry.target}: ${entry.message}`;
    try {
      await navigator.clipboard.writeText(text);
      toast.success(t("settings.system.logCopied"));
    } catch (error) {
      console.error("Failed to copy log entry:", error);
    }
  };

  const hasFilters =
    levels.length > 0 ||
    source !== "all" ||
    Boolean(dateFrom) ||
    Boolean(dateTo) ||
    Boolean(target) ||
    Boolean(keyword);

  return (
    <section className="rounded-lg border p-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold">{t("settings.system.logViewerTitle")}</h2>
          <p className="text-muted-foreground mt-1 text-xs">
            {t("settings.system.logViewerHint", { count: stats?.total ?? total })}
          </p>
        </div>
        <div className="flex shrink-0 gap-1">
          <Button
            variant="outline"
            size="sm"
            onClick={() => void refresh()}
            disabled={loading}
            title={t("settings.system.logRefresh")}
          >
            <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void clear()}
            disabled={loading}
            title={t("settings.system.logClear")}
          >
            <Trash2 className="size-3.5" />
          </Button>
        </div>
      </div>

      {stats && stats.byLevel.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {stats.byLevel.map((item) => (
            <button
              key={item.name}
              type="button"
              onClick={() => toggleLevel(item.name)}
              className={`rounded border px-1.5 py-0.5 font-mono text-[10px] transition-opacity ${
                LEVEL_COLORS[item.name] ?? LEVEL_COLORS.DEBUG
              } ${levels.length > 0 && !levels.includes(item.name) ? "opacity-40" : ""}`}
              title={t("settings.system.logToggleLevel")}
            >
              {item.name} · {item.count}
            </button>
          ))}
        </div>
      )}

      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
        <div className="col-span-2 flex items-center gap-1 sm:col-span-1">
          <Search className="text-muted-foreground size-3.5 shrink-0" />
          <Input
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            placeholder={t("settings.system.logKeyword")}
            className="h-8 text-xs"
          />
        </div>
        <Input
          value={target}
          onChange={(event) => setTarget(event.target.value)}
          placeholder={t("settings.system.logTarget")}
          className="h-8 text-xs"
        />
        <Select value={source} onValueChange={setSource}>
          <SelectTrigger className="h-8 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t("settings.system.logSourceAll")}</SelectItem>
            <SelectItem value="backend">{t("settings.system.logSourceBackend")}</SelectItem>
            <SelectItem value="frontend">{t("settings.system.logSourceFrontend")}</SelectItem>
          </SelectContent>
        </Select>
        <Input
          type="date"
          value={dateFrom}
          onChange={(event) => setDateFrom(event.target.value)}
          className="h-8 text-xs"
          title={t("settings.system.logDateFrom")}
        />
        <Input
          type="date"
          value={dateTo}
          onChange={(event) => setDateTo(event.target.value)}
          className="h-8 text-xs"
          title={t("settings.system.logDateTo")}
        />
        <Select value={order} onValueChange={(value) => setOrder(value as "desc" | "asc")}>
          <SelectTrigger className="h-8 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="desc">{t("settings.system.logOrderNewest")}</SelectItem>
            <SelectItem value="asc">{t("settings.system.logOrderOldest")}</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {hasFilters && (
        <button
          type="button"
          onClick={() => {
            setLevels([]);
            setSource("all");
            setDateFrom("");
            setDateTo("");
            setTarget("");
            setKeyword("");
          }}
          className="text-muted-foreground hover:text-foreground mt-2 flex items-center gap-1 text-xs"
        >
          <X className="size-3" />
          {t("settings.system.logResetFilters")}
        </button>
      )}

      <div className="border-border mt-3 max-h-[360px] overflow-auto rounded-md border font-mono text-[11px] leading-5">
        {entries.length === 0 ? (
          <div className="text-muted-foreground p-6 text-center font-sans text-xs">
            {loading ? t("settings.system.logLoading") : t("settings.system.logEmpty")}
          </div>
        ) : (
          entries.map((entry) => {
            const open = expanded === entry.id;
            return (
              <div
                key={entry.id}
                className={`border-border/50 hover:bg-muted/40 border-b last:border-b-0 ${
                  open ? "bg-muted/40" : ""
                }`}
              >
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => setExpanded(open ? null : entry.id)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      setExpanded(open ? null : entry.id);
                    }
                  }}
                  className="flex cursor-pointer items-start gap-2 px-2 py-1"
                >
                  <span className="text-muted-foreground shrink-0 tabular-nums">
                    {entry.timestamp.slice(11, 23)}
                  </span>
                  <span
                    className={`shrink-0 rounded border px-1 text-[10px] font-semibold ${
                      LEVEL_COLORS[entry.level] ?? LEVEL_COLORS.DEBUG
                    }`}
                  >
                    {entry.level}
                  </span>
                  <span
                    className={`shrink-0 text-[10px] ${
                      entry.source === "frontend" ? "text-purple-500" : "text-muted-foreground"
                    }`}
                    title={entry.source}
                  >
                    {entry.source === "frontend" ? "FE" : "BE"}
                  </span>
                  <span className="text-muted-foreground hidden max-w-[140px] shrink-0 truncate sm:inline">
                    {entry.target}
                  </span>
                  <span className={`min-w-0 flex-1 break-all ${LEVEL_TEXT[entry.level] ?? ""}`}>
                    {highlight(open ? entry.message : entry.message.split("\n")[0], keyword)}
                  </span>
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                      void copyEntry(entry);
                    }}
                    className="text-muted-foreground hover:text-foreground shrink-0 rounded p-0.5"
                    title={t("settings.system.logCopy")}
                  >
                    <Copy className="size-3" />
                  </button>
                </div>
                {open && (
                  <div className="text-muted-foreground border-border/50 border-t px-2 py-1.5 whitespace-pre-wrap">
                    <div>
                      {entry.timestamp} · {entry.level} · {entry.source} · {entry.target}
                      {entry.file ? ` · ${entry.file}${entry.line ? `:${entry.line}` : ""}` : ""}
                      {entry.thread ? ` · ${entry.thread}` : ""}
                    </div>
                    <div className="text-foreground mt-1 break-all">
                      {highlight(entry.message, keyword)}
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      <div className="text-muted-foreground mt-2 flex items-center justify-between text-xs">
        <span>{t("settings.system.logShowing", { shown: entries.length, total })}</span>
        {entries.length < total && (
          <Button
            variant="ghost"
            size="sm"
            disabled={loading}
            onClick={() => void fetchEntries(offset, true)}
          >
            {t("settings.system.logLoadMore")}
          </Button>
        )}
      </div>
    </section>
  );
}
