import { useEffect, useId, useState } from "react";
import { AlertCircle, ChevronDown, Download, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useAppTranslation } from "@/hooks/use-app-translation";
import type { FetchedModel } from "@/commands/services/ccs/types";
import { cn } from "@/lib/utils";
import { ModelFetchStatus } from "./fetch-models-button";

interface ModelFieldProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  models: FetchedModel[];
  loading: boolean;
  /// Accessible name for the model input.
  label?: string;
  /// Fetch failure and empty-result state, shown next to the fetch control.
  error?: string | null;
  empty?: boolean;
  invalid?: boolean;
  describedBy?: string;
  className?: string;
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
  label,
  error,
  empty,
  invalid,
  describedBy,
  className,
  onFetch,
}: ModelFieldProps) {
  const { t } = useAppTranslation();
  return (
    <div className={cn("min-w-0 space-y-1", className)}>
      <div className="flex min-w-0 gap-1">
        <Input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          aria-label={label ?? placeholder}
          aria-invalid={invalid ? true : undefined}
          aria-describedby={describedBy}
          className="min-w-0 flex-1"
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
            title={t("cc-switch.form.fetchModels")}
          >
            {loading ? (
              <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            ) : (
              <Download className="size-4" aria-hidden="true" />
            )}
          </Button>
        )}
      </div>
      {onFetch && (
        <ModelFetchStatus loading={loading} error={error} empty={empty} onRetry={onFetch} />
      )}
    </div>
  );
}

interface ModelIdFieldProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  models: FetchedModel[];
  /// Accessible name, including row context when used in a list.
  label: string;
  className?: string;
}

/// Model id input for a model-list row, with the fetched-model dropdown.
export function ModelIdField({
  value,
  onChange,
  placeholder,
  models,
  label,
  className,
}: ModelIdFieldProps) {
  return (
    <div className={cn("flex min-w-0 gap-1", className)}>
      <Input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        aria-label={label}
        className="min-w-0 flex-1"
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
  /// Accessible name, including row context when used in a list.
  label: string;
  className?: string;
}

/// Model id input over an object key: the rename is committed on blur so the
/// row is not remounted (and the input not blurred) on every keystroke. The
/// dropdown selection commits immediately.
export function ModelKeyField({
  value,
  onRename,
  placeholder,
  models,
  label,
  className,
}: ModelKeyFieldProps) {
  const { t } = useAppTranslation();
  const errorId = useId();
  const [text, setText] = useState(value);
  const [renameError, setRenameError] = useState<string | null>(null);

  useEffect(() => {
    setText(value);
    setRenameError(null);
  }, [value]);

  const select = (id: string) => {
    if (id === value) return;
    if (onRename(id)) {
      setText(id);
      setRenameError(null);
    } else {
      setRenameError(t("cc-switch.form.modelKeyDuplicate"));
    }
  };

  return (
    <div className={cn("min-w-0 space-y-1", className)}>
      <div className="flex min-w-0 gap-1">
        <Input
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setRenameError(null);
          }}
          onBlur={() => {
            const next = text.trim();
            if (!next || next === value) {
              setText(next || value);
              setRenameError(null);
            } else if (onRename(next)) {
              setRenameError(null);
            } else {
              setText(value);
              setRenameError(t("cc-switch.form.modelKeyDuplicate"));
            }
          }}
          placeholder={placeholder}
          aria-label={label}
          aria-invalid={renameError ? true : undefined}
          aria-describedby={renameError ? errorId : undefined}
          className="min-w-0 flex-1"
          autoComplete="off"
        />
        {models.length > 0 && <ModelDropdown models={models} onSelect={select} />}
      </div>
      {renameError && (
        <p id={errorId} role="alert" className="text-foreground flex items-start gap-1.5 text-xs">
          <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">{renameError}</span>
        </p>
      )}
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
    <Popover
      modal
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="shrink-0"
          aria-label={t("cc-switch.form.selectModel")}
        >
          <ChevronDown className="size-4" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        collisionPadding={8}
        className="flex max-h-[min(24rem,calc(100dvh-4rem))] w-[min(18rem,calc(100vw-2rem))] flex-col p-0"
      >
        <div className="shrink-0 border-b p-2">
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("cc-switch.form.searchModels")}
            aria-label={t("cc-switch.form.searchModels")}
            className="h-8"
            autoFocus
          />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-1">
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
                className="hover:bg-accent focus-visible:bg-accent focus-visible:outline-foreground flex w-full min-w-0 flex-col items-start gap-0.5 rounded px-2 py-1.5 text-left text-sm focus-visible:outline-2 focus-visible:-outline-offset-2"
              >
                <span className="w-full text-left break-all">{m.id}</span>
                {m.ownedBy && (
                  <span className="text-muted-foreground w-full truncate text-xs" title={m.ownedBy}>
                    {m.ownedBy}
                  </span>
                )}
              </button>
            ))
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
