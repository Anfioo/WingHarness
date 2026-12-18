import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, Loader2, Trash2 } from "lucide-react";
import type { ScoopCache } from "@/commands";
import { scoopCacheClear, scoopCacheEntries } from "@/commands";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { formatBytes, messageOf } from "@/lib/scoop/diagnostics";

type ClearResult = { kind: "failed"; count: number } | { kind: "error"; message: string } | null;

/**
 * The downloads Scoop kept in `<scoop>\cache`.
 *
 * The list is read from the folder, not from `scoop cache show`: the file name
 * carries the app and the version, and the page deletes the files itself so it
 * can leave alone the ones a rollback would need.
 */
export function ScoopCacheManager({ reloadKey }: { reloadKey: number }) {
  const { t } = useAppTranslation();
  const [cache, setCache] = useState<ScoopCache | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [clearResult, setClearResult] = useState<ClearResult>(null);
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setCache(await scoopCacheEntries());
      setLoadError(null);
    } catch (failure) {
      setLoadError(messageOf(failure));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, reloadKey]);

  const clear = useCallback(
    async (files: string[] | null) => {
      setBusy(true);
      setClearResult(null);
      try {
        const result = await scoopCacheClear(files);
        // A refused or failed file is the only part of the result the list
        // cannot show by itself, so it is reported above the rows until the
        // next cleanup; a list reload leaves this result alone.
        setClearResult(
          result.failed.length > 0 ? { kind: "failed", count: result.failed.length } : null
        );
        await load();
      } catch (failure) {
        setClearResult({ kind: "error", message: messageOf(failure) });
      } finally {
        setBusy(false);
      }
    },
    [load]
  );

  const entries = useMemo(() => {
    const rows = cache?.entries ?? [];
    const needle = filter.trim().toLowerCase();
    if (!needle) return rows;
    return rows.filter((entry) => `${entry.name}#${entry.version}`.toLowerCase().includes(needle));
  }, [cache, filter]);

  const firstLoad = loading && cache === null;

  return (
    <section className="border-border flex min-h-0 flex-col gap-3 rounded-xl border p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold">{t("scoop.diagnostics.cache.title")}</h2>
          {cache === null ? (
            firstLoad ? (
              <div className="mt-1 flex items-center gap-2">
                <Skeleton className="h-3 w-24" />
                <span className="text-muted-foreground text-xs" role="status">
                  {t("scoop.common.loading")}
                </span>
              </div>
            ) : (
              <p className="text-muted-foreground mt-1 text-xs" role="status">
                {t("scoop.status.unknown")}
              </p>
            )
          ) : (
            <p className="text-muted-foreground mt-1 text-xs tabular-nums">
              {t("scoop.diagnostics.cache.hint", { size: formatBytes(cache.total) })}
            </p>
          )}
        </div>
        <Button
          variant="outline"
          size="sm"
          disabled={busy || firstLoad || cache === null || cache.entries.length === 0}
          onClick={() => void clear(null)}
        >
          {busy ? <Loader2 className="animate-spin" /> : <Trash2 />}
          {t("scoop.diagnostics.cache.clearAll")}
        </Button>
      </div>

      {loadError && cache !== null && (
        <p role="alert" className="text-foreground flex flex-wrap items-start gap-1.5 text-xs">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-red-600 dark:text-red-400" />
          <span className="min-w-0 flex-1 break-words">{loadError}</span>
          <Button variant="outline" size="xs" disabled={loading} onClick={() => void load()}>
            {t("scoop.common.retry")}
          </Button>
        </p>
      )}

      {clearResult && (
        <p role="alert" className="text-foreground flex items-start gap-1.5 text-xs">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
          <span className="min-w-0 break-words">
            {clearResult.kind === "failed"
              ? `${t("scoop.diagnostics.cache.failed", { count: clearResult.count })} ${t(
                  "scoop.diagnostics.cache.failedHint"
                )}`
              : clearResult.message}
          </span>
        </p>
      )}

      <Input
        value={filter}
        onChange={(event) => setFilter(event.target.value)}
        placeholder={t("scoop.diagnostics.cache.filter")}
        aria-label={t("scoop.diagnostics.cache.filter")}
        className="h-8"
      />

      <div className="border-border max-h-72 min-h-0 overflow-auto rounded-lg border">
        {firstLoad ? (
          <div aria-busy="true" className="space-y-2 p-3">
            {[0, 1].map((row) => (
              <div key={row} className="space-y-1.5">
                <Skeleton className="h-4 w-32" />
                <Skeleton className="h-3 w-3/5" />
              </div>
            ))}
          </div>
        ) : loadError && cache === null ? (
          <div
            role="alert"
            className="text-foreground flex flex-col items-start gap-2 px-4 py-6 text-xs"
          >
            <span className="flex items-start gap-1.5 break-words">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-red-600 dark:text-red-400" />
              {loadError}
            </span>
            <Button variant="outline" size="xs" disabled={loading} onClick={() => void load()}>
              {t("scoop.common.retry")}
            </Button>
          </div>
        ) : entries.length === 0 ? (
          <div className="text-muted-foreground flex flex-col items-center gap-2 px-3 py-6 text-center text-xs">
            <p>
              {cache && cache.entries.length > 0
                ? t("scoop.diagnostics.cache.noMatches")
                : t("scoop.diagnostics.cache.empty")}
            </p>
            {cache && cache.entries.length > 0 ? (
              <Button variant="outline" size="xs" onClick={() => setFilter("")}>
                {t("scoop.diagnostics.clearFilter")}
              </Button>
            ) : (
              <p>{t("scoop.diagnostics.cache.emptyHint")}</p>
            )}
          </div>
        ) : (
          <ul className="divide-border divide-y">
            {entries.map((entry) => (
              <li key={entry.fileName} className="flex items-center gap-2 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm" title={entry.name}>
                    {entry.name}
                  </p>
                  <p
                    className="text-muted-foreground truncate font-mono text-xs"
                    title={entry.version}
                  >
                    {entry.version}
                  </p>
                </div>
                <span className="text-muted-foreground shrink-0 font-mono text-xs tabular-nums">
                  {formatBytes(entry.length)}
                </span>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  disabled={busy || entry.versioned}
                  title={
                    entry.versioned
                      ? t("scoop.diagnostics.cache.versionedTitle", { app: entry.name })
                      : t("scoop.diagnostics.cache.deleteTitle", { file: entry.fileName })
                  }
                  aria-label={t("scoop.diagnostics.cache.delete")}
                  onClick={() => void clear([entry.fileName])}
                >
                  <Trash2 />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
