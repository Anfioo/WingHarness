import { useState } from "react";
import { Check, Download, Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { useModelFetch } from "./use-model-fetch";
import type { AppId, Provider } from "@/commands/services/ccs/types";

interface FetchModelsButtonProps {
  app: AppId;
  buildProvider: () => Provider;
  /// Model ids already in the form; they render as added and cannot be picked twice.
  existing?: string[];
  onPick: (id: string) => void;
}

/// Fetches the provider's model list and lets the user add entries to a model
/// list or a single model field. Mirrors cc-switch's "fetch models" action.
export function FetchModelsButton({
  app,
  buildProvider,
  existing = [],
  onPick,
}: FetchModelsButtonProps) {
  const { t } = useAppTranslation();
  const { models, loading, fetch } = useModelFetch(app, buildProvider);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const filtered = q ? models.filter((model) => model.id.toLowerCase().includes(q)) : models;
  const added = new Set(existing);

  const openChange = (next: boolean) => {
    setOpen(next);
    if (next && models.length === 0 && !loading) void fetch();
  };

  return (
    <Popover open={open} onOpenChange={openChange}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm">
          <Download className="size-4" />
          {t("cc-switch.form.fetchModels")}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-0">
        <div className="flex items-center gap-2 border-b p-2">
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("cc-switch.form.searchModels")}
            className="h-8"
            autoFocus
          />
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="size-8 shrink-0"
            onClick={() => void fetch()}
            disabled={loading}
            aria-label={t("cc-switch.form.fetchModels")}
          >
            {loading ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <RefreshCw className="size-4" />
            )}
          </Button>
        </div>
        <div className="max-h-64 overflow-y-auto p-1">
          {filtered.length === 0 ? (
            <p className="text-muted-foreground px-2 py-6 text-center text-sm">
              {q
                ? t("cc-switch.form.noMatchingModels")
                : loading
                  ? t("cc-switch.form.loadingModels")
                  : t("cc-switch.form.modelsFetchedNone")}
            </p>
          ) : (
            filtered.map((model) => {
              const picked = added.has(model.id);
              return (
                <button
                  key={model.id}
                  type="button"
                  disabled={picked}
                  onClick={() => onPick(model.id)}
                  className="hover:bg-accent flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-sm disabled:opacity-60"
                >
                  <span className="truncate">{model.id}</span>
                  <span className="text-muted-foreground flex shrink-0 items-center gap-1 text-xs">
                    {model.ownedBy}
                    {picked && <Check className="size-4" />}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
