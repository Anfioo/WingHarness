import { Download, Loader2 } from "lucide-react";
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
      {loading ? <Loader2 className="size-4 animate-spin" /> : <Download className="size-4" />}
      {t("cc-switch.form.fetchModels")}
    </Button>
  );
}
