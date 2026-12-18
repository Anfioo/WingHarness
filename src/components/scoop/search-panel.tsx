import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Loader2, Search } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { scoopSearch, type ScoopSearchHit } from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";
import type { ScoopPageController } from "@/hooks/use-scoop-page";

type SearchResult = {
  query: string;
  hits: ScoopSearchHit[];
  error: string | null;
};

/**
 * Local search over the manifests of the cloned buckets, plus two ways to run
 * Scoop: install the typed name, or search every remote bucket with `scoop
 * search`. Both accept `7zip` and `scoop install 7zip`.
 */
export function ScoopSearchPanel({ page }: { page: ScoopPageController }) {
  const { t } = useAppTranslation();
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<SearchResult | null>(null);
  const [searching, setSearching] = useState(false);
  const seqRef = useRef(0);
  const busy = page.running !== null || page.preparing;

  const runSearch = useCallback(async (text: string, seq: number) => {
    setSearching(true);
    try {
      const next = await scoopSearch(text);
      if (seq !== seqRef.current) return;
      setResult({ query: text, hits: next, error: null });
    } catch (reason: unknown) {
      if (seq !== seqRef.current) return;
      setResult({
        query: text,
        hits: [],
        error: reason instanceof Error ? reason.message : String(reason),
      });
    } finally {
      if (seq === seqRef.current) setSearching(false);
    }
  }, []);

  useEffect(() => {
    const text = query.trim();
    if (!text) {
      seqRef.current += 1;
      setResult(null);
      setSearching(false);
      return;
    }

    const seq = (seqRef.current += 1);
    const timer = setTimeout(() => {
      void runSearch(text, seq);
    }, 300);

    return () => {
      clearTimeout(timer);
    };
  }, [query, runSearch]);

  const spec = query.trim();
  const current = result && result.query === spec ? result : null;
  const waiting = spec.length > 0 && current === null;
  const hits = current?.hits ?? [];

  const retry = () => {
    if (!spec) return;
    const seq = (seqRef.current += 1);
    setResult(null);
    void runSearch(spec, seq);
  };

  return (
    <div className="space-y-4">
      <section className="border-border space-y-3 rounded-xl border p-4">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-56 flex-1">
            <Search className="text-muted-foreground pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2" />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("scoop.search.placeholder")}
              aria-label={t("scoop.search.placeholder")}
              spellCheck={false}
              className="ps-8 font-mono text-xs"
            />
          </div>
          <Button disabled={busy || !spec} onClick={() => void page.installApp(spec)}>
            {t("scoop.search.install")}
          </Button>
          <Button
            variant="secondary"
            disabled={busy || !spec}
            onClick={() => void page.searchOnline(spec)}
          >
            {t("scoop.search.online")}
          </Button>
        </div>
        <p className="text-muted-foreground text-xs">{t("scoop.search.hint")}</p>
      </section>

      <section className="border-border rounded-xl border" aria-busy={waiting}>
        <header className="border-border flex items-center justify-between gap-2 border-b px-4 py-2">
          <h2 className="text-sm font-semibold">{t("scoop.search.localTitle")}</h2>
          {(searching || waiting) && (
            <span className="text-muted-foreground text-xs" role="status">
              {t("scoop.search.searching")}
            </span>
          )}
        </header>

        {waiting ? (
          <div
            role="status"
            className="text-muted-foreground flex min-h-14 items-center gap-2 px-4 py-3 text-xs"
          >
            <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden />
            {t("scoop.search.searching")}
          </div>
        ) : current?.error ? (
          <div
            role="alert"
            className="text-foreground flex flex-wrap items-center gap-2 px-4 py-3 text-xs"
          >
            <AlertTriangle className="size-3.5 shrink-0 text-red-600 dark:text-red-400" />
            <span className="min-w-0 flex-1 break-words">{current.error}</span>
            <Button variant="outline" size="xs" disabled={searching} onClick={retry}>
              {t("scoop.common.retry")}
            </Button>
          </div>
        ) : hits.length === 0 ? (
          <p className="text-muted-foreground px-4 py-3 text-xs">
            {spec ? t("scoop.search.empty") : t("scoop.search.idle")}
          </p>
        ) : (
          <ul className="divide-border divide-y">
            {hits.map((hit) => (
              <li key={`${hit.bucket}/${hit.name}`} className="flex items-start gap-3 px-4 py-2">
                <button
                  type="button"
                  onClick={() => page.openPackageDetail(hit.name, hit.bucket, false)}
                  title={t("scoop.search.openDetail", { app: hit.name })}
                  className="hover:bg-muted/60 focus-visible:outline-foreground min-w-0 flex-1 rounded-md text-start focus-visible:outline-2 focus-visible:outline-offset-2"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium">{hit.name}</span>
                    {hit.version && (
                      <span className="text-muted-foreground font-mono text-xs">{hit.version}</span>
                    )}
                    {hit.plugin && (
                      <Badge variant="outline" className="text-[10px]">
                        {t("scoop.search.pluginBadge")}
                      </Badge>
                    )}
                    {hit.bucket && (
                      <Badge variant="secondary" className="text-[10px]">
                        {hit.bucket}
                      </Badge>
                    )}
                    {hit.installed && (
                      <Badge variant="outline" className="text-[10px]">
                        {t("scoop.search.installed")}
                      </Badge>
                    )}
                  </div>
                  {hit.description && (
                    <p
                      className="text-muted-foreground mt-0.5 line-clamp-1 text-xs"
                      title={hit.description}
                    >
                      {hit.description}
                    </p>
                  )}
                </button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => void page.installApp(hit.name)}
                >
                  {t("scoop.search.installOne")}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
