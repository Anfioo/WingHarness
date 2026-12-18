import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ccsFetchModels } from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";
import type { AppId, FetchedModel, Provider } from "@/commands/services/ccs/types";

/// Fetches the model list: the current form's settingsConfig is wrapped in a
/// temporary provider and probed by the backend.
///
/// `paramsKey` identifies the connection parameters the fetch depends on. When
/// it changes, candidates from the old endpoint are withdrawn and any response
/// still in flight is ignored.
export function useModelFetch(
  app: AppId,
  buildProvider: () => Provider,
  paramsKey?: string
): {
  models: FetchedModel[];
  loading: boolean;
  error: string | null;
  empty: boolean;
  fetch: () => Promise<FetchedModel[]>;
} {
  const { t } = useAppTranslation();
  const [models, setModels] = useState<FetchedModel[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [empty, setEmpty] = useState(false);
  const requestRef = useRef(0);
  const keyRef = useRef({ app, paramsKey });

  useEffect(() => {
    if (keyRef.current.app === app && keyRef.current.paramsKey === paramsKey) return;
    keyRef.current = { app, paramsKey };
    requestRef.current += 1;
    setModels([]);
    setError(null);
    setEmpty(false);
    setLoading(false);
  }, [app, paramsKey]);

  const fetch = async (): Promise<FetchedModel[]> => {
    const requestId = ++requestRef.current;
    setLoading(true);
    setError(null);
    setEmpty(false);
    // Withdraw old candidates so a failed or empty refetch never looks like a
    // fresh result.
    setModels([]);
    try {
      const list = await ccsFetchModels(app, buildProvider());
      if (requestId !== requestRef.current) return [];
      setModels(list);
      setEmpty(list.length === 0);
      if (list.length === 0) toast.info(t("cc-switch.form.modelsFetchedNone"));
      else toast.success(t("cc-switch.form.modelsFetched", { count: list.length }));
      return list;
    } catch (fetchError) {
      if (requestId !== requestRef.current) return [];
      setError(String(fetchError));
      toast.error(String(fetchError));
      return [];
    } finally {
      if (requestId === requestRef.current) setLoading(false);
    }
  };

  return { models, loading, error, empty, fetch };
}
