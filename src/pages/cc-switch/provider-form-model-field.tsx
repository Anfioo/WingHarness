import { useEffect, useState } from "react";
import { ChevronDown, Download, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useAppTranslation } from "@/hooks/use-app-translation";
import type { FetchedModel } from "@/commands/services/ccs/types";

interface ModelFieldProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  models: FetchedModel[];
  loading: boolean;
  /// Shows the fetch button when set.
  onFetch?: () => void;
}

/// Model input plus fetch button and searchable dropdown, matching cc-switch's
/// model field.
export function ModelField({
  value,
  onChange,
  placeholder,
  models,
  loading,
  onFetch,
}: ModelFieldProps) {
  const { t } = useAppTranslation();
  return (
    <div className="flex gap-1">
      <Input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="flex-1"
        autoComplete="off"
      />
      {models.length > 0 && <ModelDropdown models={models} onSelect={onChange} />}
      {onFetch && (
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="shrink-0"
          onClick={onFetch}
          disabled={loading}
          aria-label={t("cc-switch.form.fetchModels")}
        >
          {loading ? <Loader2 className="size-4 animate-spin" /> : <Download className="size-4" />}
        </Button>
      )}
    </div>
  );
}

interface ModelIdFieldProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  models: FetchedModel[];
}

/// Model id input for a model-list row, with the fetched-model dropdown.
export function ModelIdField({ value, onChange, placeholder, models }: ModelIdFieldProps) {
  return (
    <div className="flex gap-1">
      <Input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        className="flex-1"
        autoComplete="off"
      />
      {models.length > 0 && <ModelDropdown models={models} onSelect={onChange} />}
    </div>
  );
}

interface ModelKeyFieldProps {
  value: string;
  onRename: (value: string) => boolean;
  placeholder: string;
  models: FetchedModel[];
}

/// Model id input over an object key: the rename is committed on blur so the
/// row is not remounted (and the input not blurred) on every keystroke. The
/// dropdown selection commits immediately.
export function ModelKeyField({ value, onRename, placeholder, models }: ModelKeyFieldProps) {
  const [text, setText] = useState(value);

  useEffect(() => {
    setText(value);
  }, [value]);

  const select = (id: string) => {
    if (id !== value && onRename(id)) setText(id);
  };

  return (
    <div className="flex gap-1">
      <Input
        value={text}
        onChange={(event) => setText(event.target.value)}
        onBlur={() => {
          const next = text.trim();
          if (!next || next === value || onRename(next)) {
            setText(next || value);
          } else {
            setText(value);
          }
        }}
        placeholder={placeholder}
        className="flex-1"
        autoComplete="off"
      />
      {models.length > 0 && <ModelDropdown models={models} onSelect={select} />}
    </div>
  );
}

/// Searchable model dropdown (grouped by ownedBy; flat rows without a vendor
/// are listed directly).
function ModelDropdown({
  models,
  onSelect,
}: {
  models: FetchedModel[];
  onSelect: (id: string) => void;
}) {
  const { t } = useAppTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const filtered = q ? models.filter((m) => m.id.toLowerCase().includes(q)) : models;

  return (
    <Popover modal open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="shrink-0"
          aria-label={t("cc-switch.form.selectModel")}
        >
          <ChevronDown className="size-4" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 p-0">
        <div className="border-b p-2">
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("cc-switch.form.searchModels")}
            className="h-8"
            autoFocus
          />
        </div>
        <div className="max-h-64 overflow-y-auto p-1">
          {filtered.length === 0 ? (
            <p className="text-muted-foreground px-2 py-6 text-center text-sm">
              {t("cc-switch.form.noMatchingModels")}
            </p>
          ) : (
            filtered.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => {
                  onSelect(m.id);
                  setOpen(false);
                  setQuery("");
                }}
                className="hover:bg-accent flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-sm"
              >
                <span className="truncate">{m.id}</span>
                {m.ownedBy && (
                  <span className="text-muted-foreground shrink-0 text-xs">{m.ownedBy}</span>
                )}
              </button>
            ))
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
