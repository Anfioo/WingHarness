/**
 * The model field: a free-text box plus a dropdown of the models the active
 * Claude provider really serves.
 *
 * The list comes from the provider's own `GET /v1/models` (the same call the
 * CC Switch provider form uses), not from a hard-coded alias table: the CLI does
 * accept `opus`/`sonnet`/`haiku`, but a provider behind `ANTHROPIC_BASE_URL`
 * usually serves entirely different names, and a variant id such as
 * `deepseek-v4.1-flash[1M]` only exists as free text — which is why the input
 * stays editable.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, ChevronDown, Loader2, RotateCw } from "lucide-react";
import { ccsFetchModels, ccsGetCurrentProvider, ccsGetProviders } from "@/commands";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useAppTranslation } from "@/hooks/use-app-translation";

/** One row of the dropdown; `id` of "" is the "follow the CLI config" entry. */
function ModelItem({
  label,
  hint,
  selected,
  onSelect,
}: {
  label: string;
  hint?: string;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      onClick={onSelect}
      className="hover:bg-accent hover:text-accent-foreground focus-visible:outline-foreground flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm focus-visible:outline-2 focus-visible:-outline-offset-2"
    >
      <span className="min-w-0 flex-1 truncate font-mono text-xs" title={label}>
        {label}
      </span>
      {hint && <span className="text-muted-foreground shrink-0 text-xs">{hint}</span>}
      <span className="flex size-3.5 shrink-0 items-center justify-center" aria-hidden>
        {selected && <Check className="size-3.5" />}
      </span>
    </button>
  );
}

export function ModelPicker({
  value,
  disabled,
  onChange,
}: {
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const { t } = useAppTranslation();
  const [draft, setDraft] = useState(value);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [models, setModels] = useState<string[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  // The field is free text, so it follows the committed value from outside.
  useEffect(() => setDraft(value), [value]);

  const load = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      const [providers, current] = await Promise.all([
        ccsGetProviders("claude"),
        ccsGetCurrentProvider("claude"),
      ]);
      const provider = providers.find((item) => item.id === current) ?? providers[0];
      if (!provider) {
        setModels([]);
        return;
      }
      const list = await ccsFetchModels("claude", provider);
      setModels(list.map((model) => model.id));
    } catch {
      setFailed(true);
      setModels([]);
    } finally {
      setLoading(false);
    }
  }, []);

  // Fetched the first time the list opens: the chat page rarely needs it, and an
  // unreachable provider must not delay the conversation.
  useEffect(() => {
    if (open && models === null && !loading) void load();
  }, [open, models, loading, load]);

  const commit = () => {
    const next = draft.trim();
    if (next !== value) onChange(next);
  };

  const q = query.trim().toLowerCase();
  const filtered = useMemo(() => {
    if (!q) return models ?? [];
    return (models ?? []).filter((id) => id.toLowerCase().includes(q));
  }, [models, q]);

  const choose = (next: string) => {
    setDraft(next);
    onChange(next);
    setOpen(false);
    setQuery("");
  };

  return (
    <div className="flex min-w-0 shrink items-center gap-1">
      <Input
        className="h-8 w-40 min-w-0 font-mono text-xs"
        value={draft}
        disabled={disabled}
        aria-label={t("claudeChat.modelDefault")}
        placeholder={t("claudeChat.modelDefault")}
        title={t("claudeChat.modelHint")}
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
        }}
      />
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setQuery("");
        }}
      >
        <PopoverTrigger asChild>
          <Button
            variant="outline"
            size="icon-sm"
            className="size-8 shrink-0"
            disabled={disabled}
            aria-label={t("claudeChat.modelChoose")}
            title={t("claudeChat.modelChoose")}
          >
            {loading ? (
              <Loader2 className="size-4 animate-spin" aria-hidden />
            ) : (
              <ChevronDown className="size-4" aria-hidden />
            )}
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-72 p-0">
          <div className="border-b p-2">
            <Input
              className="h-8"
              value={query}
              aria-label={t("claudeChat.modelSearch")}
              placeholder={t("claudeChat.modelSearch")}
              onChange={(event) => setQuery(event.target.value)}
              autoFocus
            />
          </div>
          <div
            role="listbox"
            aria-label={t("claudeChat.modelChoose")}
            className="max-h-64 overflow-y-auto p-1"
          >
            {loading && models === null ? (
              <p className="text-muted-foreground px-2 py-6 text-center text-sm">
                {t("claudeChat.modelLoading")}
              </p>
            ) : (
              <>
                {!q && (
                  <ModelItem
                    label={t("claudeChat.modelDefault")}
                    selected={value === ""}
                    onSelect={() => choose("")}
                  />
                )}
                {filtered.length === 0 ? (
                  <div className="flex flex-col items-center gap-2 px-2 py-6 text-center">
                    <p className="text-muted-foreground text-sm">
                      {failed ? t("claudeChat.modelFetchFailed") : t("claudeChat.modelEmpty")}
                    </p>
                    {failed && (
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() => void load()}
                        disabled={loading}
                      >
                        <RotateCw className="size-3" aria-hidden />
                        {t("claudeChat.historyRetry")}
                      </Button>
                    )}
                  </div>
                ) : (
                  filtered.map((id) => (
                    <ModelItem
                      key={id}
                      label={id}
                      selected={value === id}
                      onSelect={() => choose(id)}
                    />
                  ))
                )}
              </>
            )}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
