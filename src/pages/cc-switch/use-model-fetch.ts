import { useState } from "react";
import { toast } from "sonner";
import { ccsFetchModels } from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";
import type { AppId, FetchedModel, Provider } from "@/commands/services/ccs/types";

/// Fetches the model list: the current form's settingsConfig is wrapped in a
/// temporary provider and probed by the backend.
export function useModelFetch(
  app: AppId,
  buildProvider: () => Provider
): {
  models: FetchedModel[];
  loading: boolean;
  fetch: () => Promise<FetchedModel[]>;
} {
  const { t } = useAppTranslation();
  const [models, setModels] = useState<FetchedModel[]>([]);
  const [loading, setLoading] = useState(false);

  const fetch = async (): Promise<FetchedModel[]> => {
    setLoading(true);
    try {
      const list = await ccsFetchModels(app, buildProvider());
      setModels(list);
      if (list.length === 0) toast.info(t("cc-switch.form.modelsFetchedNone"));
      else toast.success(t("cc-switch.form.modelsFetched", { count: list.length }));
      return list;
    } catch (error) {
      toast.error(String(error));
      return [];
    } finally {
      setLoading(false);
    }
  };

  return { models, loading, fetch };
}
