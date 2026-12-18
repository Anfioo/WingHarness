import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, CircleAlert, Info, Loader2, RefreshCw } from "lucide-react";
import {
  mcphubListServers,
  mcphubRecentLogs,
  type LogEntry,
  type LogLevel,
  type ServerView,
} from "@/commands";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { Badge, InlineError } from "./ui-bits";

const levelTone: Record<LogLevel, "gray" | "amber" | "red"> = {
  info: "gray",
  warn: "amber",
  error: "red",
};

const levelIcons: Record<LogLevel, ReactNode> = {
  info: <Info className="size-3" aria-hidden />,
  warn: <AlertTriangle className="size-3" aria-hidden />,
  error: <CircleAlert className="size-3" aria-hidden />,
};

function formatTime(ts: number) {
  const d = new Date(ts);
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function LogsTab() {
  const { t } = useAppTranslation();
  const limitId = useId();
  const limitErrorId = `${limitId}-error`;
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [servers, setServers] = useState<ServerView[]>([]);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [serverFilter, setServerFilter] = useState<string>("all");
  const [levelFilter, setLevelFilter] = useState<string>("all");
  const [limitDraft, setLimitDraft] = useState("50");
  const [appliedLimit, setAppliedLimit] = useState(50);
  const [limitError, setLimitError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const key = `${serverFilter}|${levelFilter}|${appliedLimit}`;
    const [logsResult, serversResult] = await Promise.allSettled([
      mcphubRecentLogs({
        server: serverFilter === "all" ? undefined : serverFilter,
        level: levelFilter === "all" ? undefined : (levelFilter as LogLevel),
        limit: appliedLimit,
      }),
      mcphubListServers(),
    ]);
    let failed = false;
    if (logsResult.status === "fulfilled") {
      setEntries(logsResult.value);
      setLoadedKey(key);
    } else {
      console.error("mcphub recent logs:", logsResult.reason);
      failed = true;
    }
    if (serversResult.status === "fulfilled") {
      setServers(serversResult.value);
    } else {
      console.error("mcphub list servers:", serversResult.reason);
      failed = true;
    }
    setLoadError(failed);
    setLoading(false);
    setLoaded(true);
  }, [serverFilter, levelFilter, appliedLimit]);

  useEffect(() => {
    void load();
  }, [load]);

  // Newest at top; reset the scroll position when a fresh page arrives.
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = 0;
  }, [entries]);

  const levelLabel = useMemo<Record<LogLevel, string>>(
    () => ({
      info: t("mcphub.logs.levelInfo"),
      warn: t("mcphub.logs.levelWarn"),
      error: t("mcphub.logs.levelError"),
    }),
    [t]
  );

  const commitLimit = () => {
    const trimmed = limitDraft.trim();
    const value = Number(trimmed);
    if (!trimmed || !Number.isFinite(value) || value < 10 || value > 500) {
      setLimitError(t("mcphub.logs.limitRange"));
      return;
    }
    const next = Math.round(value);
    setLimitError(null);
    setLimitDraft(String(next));
    if (next !== appliedLimit) setAppliedLimit(next);
  };

  const serverLabel = serverFilter === "all" ? t("mcphub.logs.filterAllServers") : serverFilter;
  const currentKey = `${serverFilter}|${levelFilter}|${appliedLimit}`;
  const hasCurrentEntries = loadedKey === currentKey;

  const renderList = () => (
    <div
      ref={listRef}
      className="bg-muted/40 min-h-32 flex-1 overflow-auto rounded-lg border px-3 py-2 font-mono text-xs leading-5 select-text"
    >
      {entries.map((entry, idx) => (
        <div
          key={idx}
          className="flex flex-wrap items-start gap-x-2 gap-y-1 border-b py-1 last:border-b-0"
        >
          <span className="text-muted-foreground w-[19ch] shrink-0 tabular-nums">
            {formatTime(entry.ts)}
          </span>
          <Badge tone={levelTone[entry.level]} className="min-w-14 justify-center">
            {levelIcons[entry.level]}
            {levelLabel[entry.level]}
          </Badge>
          {entry.server && (
            <span className="text-foreground max-w-40 shrink-0 truncate font-medium">
              [{entry.server}]
            </span>
          )}
          <span className="text-foreground min-w-0 grow basis-64 break-words whitespace-pre-wrap">
            {entry.message}
          </span>
        </div>
      ))}
    </div>
  );

  return (
    <div className="short:gap-2 flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex shrink-0 flex-wrap items-center gap-2 @max-xl:gap-1.5">
        <Select value={serverFilter} onValueChange={setServerFilter}>
          <SelectTrigger
            size="sm"
            className="w-44 @max-xl:w-32"
            aria-label={t("mcphub.logs.filterServer")}
            title={serverLabel}
          >
            <SelectValue>
              <span className="truncate">{serverLabel}</span>
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value="all">{t("mcphub.logs.filterAllServers")}</SelectItem>
              {servers.map((s) => (
                <SelectItem key={s.name} value={s.name}>
                  {s.name}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>

        <Select value={levelFilter} onValueChange={setLevelFilter}>
          <SelectTrigger
            size="sm"
            className="w-32 @max-xl:w-28 @max-xl:px-2"
            aria-label={t("mcphub.logs.filterLevel")}
          >
            <SelectValue placeholder={t("mcphub.logs.filterAllLevels")} />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value="all">{t("mcphub.logs.filterAllLevels")}</SelectItem>
              <SelectItem value="info">{levelLabel.info}</SelectItem>
              <SelectItem value="warn">{levelLabel.warn}</SelectItem>
              <SelectItem value="error">{levelLabel.error}</SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>

        <label htmlFor={limitId} className="flex items-center gap-1.5 text-xs">
          <span className="text-muted-foreground">{t("mcphub.logs.limit")}:</span>
          <Input
            id={limitId}
            type="number"
            min={10}
            max={500}
            className="h-8 w-20 tabular-nums @max-xl:w-16 @max-xl:px-2"
            value={limitDraft}
            aria-invalid={limitError ? true : undefined}
            aria-describedby={limitError ? limitErrorId : undefined}
            onChange={(e) => {
              setLimitDraft(e.target.value);
              if (limitError) setLimitError(null);
            }}
            onBlur={commitLimit}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                commitLimit();
              }
            }}
          />
        </label>

        <Button
          variant="outline"
          size="sm"
          onClick={() => void load()}
          disabled={loading}
          aria-busy={loading}
          className="ml-auto"
        >
          {loading ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
          {loading ? t("mcphub.logs.refreshing") : t("mcphub.logs.refresh")}
        </Button>
      </div>

      {limitError && (
        <p
          role="alert"
          id={limitErrorId}
          className="text-foreground flex items-center gap-1 text-xs"
        >
          <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
          {limitError}
        </p>
      )}

      {!loaded && loading ? (
        <div className="flex h-32 items-center justify-center gap-2 text-sm">
          <Loader2 className="size-4 animate-spin" />
          {t("mcphub.loading")}
        </div>
      ) : loadError ? (
        <>
          <InlineError
            message={t("mcphub.logs.loadFailed")}
            detail={hasCurrentEntries && entries.length > 0 ? t("mcphub.staleHint") : undefined}
            onRetry={() => void load()}
            retrying={loading}
          />
          {hasCurrentEntries && entries.length > 0 && renderList()}
        </>
      ) : loading && !hasCurrentEntries ? (
        <div className="flex h-32 items-center justify-center gap-2 text-sm">
          <Loader2 className="size-4 animate-spin" />
          {t("mcphub.loading")}
        </div>
      ) : entries.length === 0 ? (
        <div className="border-border/60 rounded-lg border border-dashed p-8 text-center text-sm">
          <p className="text-muted-foreground">{t("mcphub.logs.empty")}</p>
        </div>
      ) : (
        renderList()
      )}
    </div>
  );
}
