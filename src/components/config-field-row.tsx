import { useEffect, useId, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { Label } from "@/components/ui/label";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { PluginConfigField } from "@/commands";

/**
 * Stands in for an empty option value on the wire to Radix.
 *
 * A manifest may declare an option with an empty value to mean "not set", but
 * Radix refuses `""` as a `Select.Item` value: it renders the items even while
 * the menu is closed (to collect them), so an empty one throws during render.
 * In the frameless, transparent window the plugin config lives in, an unmounted
 * tree just looks like a window that opens and vanishes — no message, no clue.
 * The sentinel keeps the empty state expressible without ever handing Radix one.
 */
const UNSET_OPTION = "__plugin-config-unset__";

/** The value Radix is given for a field's current value. */
function toRadix(value: unknown): string {
  const text = typeof value === "string" ? value : "";
  return text === "" ? UNSET_OPTION : text;
}

/** The value a manifest means by whatever Radix handed back. */
function fromRadix(value: string): string {
  return value === UNSET_OPTION ? "" : value;
}

/** One declared setting, rendered according to the type its manifest asked for. */
export function ConfigFieldRow({
  field,
  value,
  onChange,
}: {
  field: PluginConfigField;
  value: unknown;
  onChange: (value: unknown) => void;
}) {
  const id = useId();
  const labelId = `${id}-label`;
  const hintId = field.hint ? `${id}-hint` : undefined;
  const isBoolean = field.type === "boolean";
  // A SelectTrigger is a button, not a labelable form element, so the label is
  // tied to it through aria-labelledby alone; native controls keep htmlFor too.
  const customControl = isBoolean || field.options.length > 0;

  const label = (
    <Label
      id={labelId}
      htmlFor={customControl ? undefined : id}
      className="text-sm leading-snug font-medium"
    >
      {field.label || field.key}
    </Label>
  );
  const hint =
    field.hint !== null && field.hint !== "" ? (
      <p id={hintId} className="text-muted-foreground text-xs [overflow-wrap:anywhere]">
        {field.hint}
      </p>
    ) : null;

  if (isBoolean) {
    return (
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {label}
          <ConfigFieldInput
            id={id}
            labelId={labelId}
            hintId={hintId}
            field={field}
            value={value}
            onChange={onChange}
          />
        </div>
        {hint}
      </div>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-1">
      {label}
      {hint}
      <ConfigFieldInput
        id={id}
        labelId={labelId}
        hintId={hintId}
        field={field}
        value={value}
        onChange={onChange}
      />
    </div>
  );
}

function ConfigFieldInput({
  id,
  labelId,
  hintId,
  field,
  value,
  onChange,
}: {
  id: string;
  labelId: string;
  hintId: string | undefined;
  field: PluginConfigField;
  value: unknown;
  onChange: (value: unknown) => void;
}) {
  const { t } = useAppTranslation();

  // A `boolean` with options is a two-state toggle: the two options are its
  // states, and `trueValue` names the one that means "on". The button shows the
  // current state's label and fills in when it is the on one, and hands back the
  // literal stored in the file (the option's `value`), never a translated bool.
  // The loader guarantees `trueValue` is set and matches an option, so there is
  // nothing to guess here.
  if (field.type === "boolean" && field.options.length > 0) {
    const isOn = value === field.trueValue;
    const off = field.options.find((option) => option.value !== field.trueValue);
    const shown = field.options.find((option) => option.value === value);
    return (
      <Button
        id={id}
        type="button"
        aria-labelledby={labelId}
        aria-pressed={isOn}
        aria-describedby={[`${id}-value`, hintId].filter(Boolean).join(" ") || undefined}
        variant={isOn ? "default" : "outline"}
        size="sm"
        className="h-auto min-h-7 max-w-full px-2.5 py-1 text-left whitespace-normal"
        onClick={() => onChange(isOn ? off?.value : field.trueValue)}
      >
        <span id={`${id}-value`}>{shown ? shown.label || shown.value : String(value ?? "")}</span>
      </Button>
    );
  }

  // Any other field with options is a dropdown: a `select`'s list of N choices.
  // The dropdown hands back the option's literal text, which is exactly what the
  // write path stores.
  if (field.options.length > 0) {
    return (
      <Select value={toRadix(value)} onValueChange={(next) => onChange(fromRadix(next))}>
        <SelectTrigger
          id={id}
          aria-labelledby={labelId}
          aria-describedby={hintId}
          className="w-full"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {field.options.map((option) => (
            <SelectItem
              key={option.value === "" ? UNSET_OPTION : option.value}
              value={option.value === "" ? UNSET_OPTION : option.value}
            >
              {/* An option with no label of its own still needs something to
                  show; a dash reads as "nothing set" in any language. */}
              {option.label || option.value || "—"}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  }

  switch (field.type) {
    case "boolean":
      return (
        <Button
          id={id}
          type="button"
          aria-labelledby={labelId}
          aria-pressed={Boolean(value)}
          aria-describedby={hintId}
          variant={value ? "default" : "outline"}
          size="sm"
          onClick={() => onChange(!value)}
        >
          {value ? t("plugins.valueOn") : t("plugins.valueOff")}
        </Button>
      );

    case "number":
      return (
        <NumberField
          id={id}
          labelId={labelId}
          hintId={hintId}
          field={field}
          value={value}
          onChange={onChange}
        />
      );

    case "select":
      // A select is a choice, so it always has options and was handled above.
      // Reaching here means a manifest declared one with no options at all:
      // render it as free text rather than an empty dropdown.
      return (
        <Input
          id={id}
          aria-labelledby={labelId}
          aria-describedby={hintId}
          value={typeof value === "string" ? value : ""}
          onChange={(event) => onChange(event.target.value)}
        />
      );

    case "textarea":
      return (
        <Textarea
          id={id}
          aria-labelledby={labelId}
          aria-describedby={hintId}
          rows={3}
          value={typeof value === "string" ? value : ""}
          onChange={(event) => onChange(event.target.value)}
        />
      );

    default:
      return (
        <Input
          id={id}
          aria-labelledby={labelId}
          aria-describedby={hintId}
          value={typeof value === "string" ? value : ""}
          onChange={(event) => onChange(event.target.value)}
        />
      );
  }
}

/**
 * A numeric setting keeps its own draft so an out-of-range value stays on
 * screen for the user to correct instead of being sent to the file and
 * normalised away on the next render.
 */
function NumberField({
  id,
  labelId,
  hintId,
  field,
  value,
  onChange,
}: {
  id: string;
  labelId: string;
  hintId: string | undefined;
  field: PluginConfigField;
  value: unknown;
  onChange: (value: unknown) => void;
}) {
  const { t } = useAppTranslation();
  const errorId = `${id}-error`;
  const [draft, setDraft] = useState(typeof value === "number" ? String(value) : "");
  const [error, setError] = useState<string | null>(null);

  // Follow values that arrive from outside (a reload, or the parent echoing
  // back our own valid edit) without discarding an invalid draft in progress.
  useEffect(() => {
    setError(null);
    if (typeof value === "number") {
      setDraft((current) =>
        current.trim() !== "" && Number(current) === value ? current : String(value)
      );
    } else if (value === null || value === undefined) {
      setDraft((current) =>
        current.trim() === "" || Number.isNaN(Number(current)) ? current : ""
      );
    }
  }, [value]);

  const handleChange = (next: string) => {
    setDraft(next);

    if (next.trim() === "") {
      setError(null);
      onChange(null);
      return;
    }

    const parsed = Number(next);
    if (!Number.isFinite(parsed)) {
      setError(t("pluginConfig.numberInvalid"));
      return;
    }

    const belowMin = field.min !== null && parsed < field.min;
    const aboveMax = field.max !== null && parsed > field.max;
    if (belowMin || aboveMax) {
      if (field.min !== null && field.max !== null) {
        setError(t("pluginConfig.numberBetween", { min: field.min, max: field.max }));
      } else if (belowMin && field.min !== null) {
        setError(t("pluginConfig.numberMin", { min: field.min }));
      } else {
        setError(t("pluginConfig.numberMax", { max: field.max }));
      }
      return;
    }

    setError(null);
    onChange(parsed);
  };

  return (
    <>
      <Input
        id={id}
        type="number"
        value={draft}
        min={field.min ?? undefined}
        max={field.max ?? undefined}
        aria-labelledby={labelId}
        aria-describedby={
          [hintId, error ? errorId : undefined].filter(Boolean).join(" ") || undefined
        }
        aria-invalid={error ? true : undefined}
        onChange={(event) => handleChange(event.target.value)}
      />
      {error && (
        <p id={errorId} role="alert" className="text-foreground flex items-start gap-1.5 text-xs">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 [overflow-wrap:anywhere]">{error}</span>
        </p>
      )}
    </>
  );
}
