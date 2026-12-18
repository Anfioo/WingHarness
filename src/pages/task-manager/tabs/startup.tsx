import { useMemo, useState } from "react";
import { TriangleAlert } from "lucide-react";
import { argusErrorKey, isArgusError } from "@/commands";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useTaskManagerStartup } from "@/hooks/use-task-manager-startup";
import { StartupTable } from "@/components/task-manager/startup-table";
import { StartupToolbar } from "@/components/task-manager/startup-toolbar";
import {
  filterStartupItems,
  sortStartupItems,
  type StartupSort,
} from "@/lib/task-manager/startup-rows";

export function StartupTab() {
  const { t } = useAppTranslation();
  const { items, loading, error, pending, unconfirmed, load, setEnabled } = useTaskManagerStartup();
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<StartupSort>("name");
  const [desc, setDesc] = useState(false);
  const filtered = useMemo(
    () => sortStartupItems(filterStartupItems(items, query), sort, desc),
    [items, query, sort, desc]
  );
  const enabled = items.filter((item) => item.enabled).length;
  const errorMessage = error
    ? isArgusError(error)
      ? t(argusErrorKey(error.code))
      : t("taskManager.error.internal")
    : null;

  const handleSort = (next: StartupSort) => {
    if (next === sort) {
      setDesc((current) => !current);
      return;
    }
    setSort(next);
    setDesc(false);
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <StartupToolbar
        query={query}
        onQueryChange={setQuery}
        onRefresh={() => void load()}
        loading={loading}
        total={items.length}
        enabled={enabled}
      />

      {error !== null && items.length > 0 && (
        <div
          role="alert"
          className="border-destructive/40 bg-destructive/5 text-foreground flex flex-wrap items-start gap-2 rounded-lg border px-3 py-2 text-xs"
        >
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="text-foreground text-sm font-medium">{t("taskManager.startup.stale")}</p>
            {errorMessage && <p className="mt-0.5 break-words">{errorMessage}</p>}
          </div>
          <Button variant="outline" size="xs" onClick={() => void load()}>
            {t("taskManager.actions.refresh")}
          </Button>
        </div>
      )}

      {loading && items.length === 0 ? (
        <div
          role="status"
          aria-busy="true"
          className="border-border bg-card flex min-h-0 flex-1 flex-col gap-3 rounded-xl border p-4"
        >
          <span className="sr-only">{t("taskManager.startup.empty.loading")}</span>
          {Array.from({ length: 8 }, (_, index) => (
            <Skeleton key={index} className="h-8 w-full" />
          ))}
        </div>
      ) : error !== null && items.length === 0 ? (
        <div className="border-border bg-card flex flex-1 flex-col items-center justify-center gap-2 rounded-xl border px-6 text-center">
          <TriangleAlert className="size-6" aria-hidden />
          <p className="text-sm font-medium">{t("taskManager.startup.empty.error")}</p>
          {errorMessage && (
            <p className="text-muted-foreground max-w-md text-xs break-words">{errorMessage}</p>
          )}
          <Button variant="outline" size="sm" onClick={() => void load()}>
            {t("taskManager.actions.refresh")}
          </Button>
        </div>
      ) : items.length === 0 ? (
        <div className="border-border bg-card flex flex-1 flex-col items-center justify-center gap-2 rounded-xl border px-6 text-center">
          <p className="text-sm font-medium">{t("taskManager.startup.empty.none")}</p>
        </div>
      ) : filtered.length === 0 ? (
        <div className="border-border bg-card flex flex-1 flex-col items-center justify-center gap-2 rounded-xl border px-6 text-center">
          <p className="text-sm font-medium">{t("taskManager.startup.empty.noMatch")}</p>
          {query && (
            <Button variant="outline" size="sm" onClick={() => setQuery("")}>
              {t("taskManager.startup.empty.clear")}
            </Button>
          )}
        </div>
      ) : (
        <StartupTable
          items={filtered}
          pending={pending}
          unconfirmed={unconfirmed}
          sort={sort}
          desc={desc}
          onSort={handleSort}
          onToggle={(item, value) => void setEnabled(item, value)}
        />
      )}
    </div>
  );
}
