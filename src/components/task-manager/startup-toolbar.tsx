import { LoaderCircle, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { SearchField } from "./search-field";

export function StartupToolbar({
  query,
  onQueryChange,
  onRefresh,
  loading,
  total,
  enabled,
}: {
  query: string;
  onQueryChange: (value: string) => void;
  onRefresh: () => void;
  loading: boolean;
  total: number;
  enabled: number;
}) {
  const { t } = useAppTranslation();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <SearchField
        value={query}
        onChange={onQueryChange}
        placeholder={t("taskManager.startup.search.placeholder")}
        ariaLabel={t("taskManager.startup.search.aria")}
        clearLabel={t("taskManager.startup.search.clear")}
        className="min-w-48"
      />
      <span className="text-muted-foreground text-xs tabular-nums">
        {t("taskManager.startup.summary", { enabled, total })}
      </span>
      <Button
        variant="outline"
        size="sm"
        disabled={loading}
        aria-busy={loading || undefined}
        onClick={onRefresh}
      >
        {loading ? (
          <LoaderCircle className="size-4 animate-spin" />
        ) : (
          <RefreshCw className="size-4" />
        )}
        {t(loading ? "taskManager.snapshot.refreshing" : "taskManager.actions.refresh")}
      </Button>
    </div>
  );
}
