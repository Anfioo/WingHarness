import { AlertCircle, Download, Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAppTranslation } from "@/hooks/use-app-translation";

interface FetchModelsButtonProps {
  loading: boolean;
  onFetch: () => void;
}

/// Refreshes the provider's model list. The fetched models are offered by the
/// dropdown on each model-id field.
export function FetchModelsButton({ loading, onFetch }: FetchModelsButtonProps) {
  const { t } = useAppTranslation();
  return (
    <Button type="button" variant="outline" size="sm" onClick={onFetch} disabled={loading}>
      {loading ? (
        <Loader2 className="size-4 animate-spin" aria-hidden="true" />
      ) : (
        <Download className="size-4" aria-hidden="true" />
      )}
      {loading ? t("cc-switch.form.loadingModels") : t("cc-switch.form.fetchModels")}
    </Button>
  );
}

interface ModelFetchStatusProps {
  loading?: boolean;
  error?: string | null;
  empty?: boolean;
  onRetry?: () => void;
}

/// Inline status for a model-list fetch: busy, failure with retry, or an empty
/// result. Manual model entry stays available in every state.
export function ModelFetchStatus({ loading, error, empty, onRetry }: ModelFetchStatusProps) {
  const { t } = useAppTranslation();

  if (loading) {
    return (
      <p role="status" className="text-muted-foreground flex items-center gap-1.5 text-xs">
        <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />
        {t("cc-switch.form.loadingModels")}
      </p>
    );
  }

  if (error) {
    return (
      <div role="alert" className="text-foreground flex flex-wrap items-start gap-1.5 text-xs">
        <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1 break-words">
          {t("cc-switch.form.modelsFetchFailed")} {error}
        </span>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="focus-visible:outline-foreground inline-flex shrink-0 items-center gap-1 rounded-sm font-medium underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2"
          >
            <RefreshCw className="size-3" aria-hidden="true" />
            {t("cc-switch.form.retry")}
          </button>
        )}
      </div>
    );
  }

  if (empty) {
    return <p className="text-muted-foreground text-xs">{t("cc-switch.form.modelsFetchedNone")}</p>;
  }

  return null;
}
