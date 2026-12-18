import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import { AlertCircle, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useAppTranslation } from "@/hooks/use-app-translation";
import type { AppFormProps } from "./types";

/// Shared field kit for every per-app provider form.
///
/// F tracks may use these components but must not modify them.

export { ModelField, ModelIdField, ModelKeyField } from "../provider-form-model-field";

interface TextFieldProps {
  id?: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  hint?: string;
  error?: string;
  type?: "text" | "password" | "url";
}

/// Single-line text input with a label and optional hint.
export function TextField({
  id,
  label,
  value,
  onChange,
  placeholder,
  hint,
  error,
  type = "text",
}: TextFieldProps) {
  const autoId = useId();
  const inputId = id ?? autoId;
  const hintId = hint ? `${inputId}-hint` : undefined;
  const errorId = error ? `${inputId}-error` : undefined;
  const describedBy = [errorId, hintId].filter(Boolean).join(" ") || undefined;

  return (
    <div className="min-w-0 space-y-1.5">
      <Label htmlFor={inputId}>{label}</Label>
      <Input
        id={inputId}
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        autoComplete={type === "password" ? "off" : undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
      />
      {error && (
        <p id={errorId} className="text-foreground flex items-start gap-1.5 text-xs">
          <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">{error}</span>
        </p>
      )}
      {hint && (
        <p id={hintId} className="text-muted-foreground text-xs">
          {hint}
        </p>
      )}
    </div>
  );
}

/// Provider display name.
export function NameField(props: Omit<TextFieldProps, "label" | "type">) {
  const { t } = useAppTranslation();
  return (
    <TextField
      {...props}
      label={t("cc-switch.form.name")}
      hint={props.hint ?? t("cc-switch.form.nameRequiredHint")}
    />
  );
}

/// Provider notes.
export function NotesField(props: Omit<TextFieldProps, "label" | "type">) {
  const { t } = useAppTranslation();
  return <TextField {...props} label={t("cc-switch.form.notes")} />;
}

/// Provider website.
export function WebsiteField(props: Omit<TextFieldProps, "label" | "type">) {
  const { t } = useAppTranslation();
  return <TextField {...props} label={t("cc-switch.form.website")} type="url" />;
}

/// Secret input (API key / token).
export function SecretField(props: Omit<TextFieldProps, "label" | "type">) {
  const { t } = useAppTranslation();
  return <TextField {...props} label={t("cc-switch.form.apiKey")} type="password" />;
}

interface SelectFieldProps {
  id?: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
  hint?: string;
  placeholder?: string;
}

/// Select input with a label and optional hint.
export function SelectField({
  id,
  label,
  value,
  onChange,
  options,
  hint,
  placeholder,
}: SelectFieldProps) {
  const autoId = useId();
  const triggerId = id ?? autoId;
  const hintId = hint ? `${triggerId}-hint` : undefined;

  return (
    <div className="min-w-0 space-y-1.5">
      <Label htmlFor={triggerId}>{label}</Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id={triggerId} className="w-full min-w-0" aria-describedby={hintId}>
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {hint && (
        <p id={hintId} className="text-muted-foreground text-xs">
          {hint}
        </p>
      )}
    </div>
  );
}

interface RawJsonEditorProps {
  value: Record<string, unknown>;
  onChange: (value: Record<string, unknown>) => void;
  onValidityChange?: (valid: boolean) => void;
  label?: string;
  hint?: string;
  /// Extra controls rendered above the textarea.
  children?: ReactNode;
}

/// Raw JSON editor over a `settings_config` object.
///
/// Keeps local text so typing does not re-format under the cursor; external
/// object changes replace the text only while the draft is valid, so other
/// fields never silently overwrite an invalid draft.
export function RawJsonEditor({
  value,
  onChange,
  onValidityChange,
  label,
  hint,
  children,
}: RawJsonEditorProps) {
  const { t } = useAppTranslation();
  const autoId = useId();
  const textareaId = `${autoId}-raw-json`;
  const hintId = hint ? `${textareaId}-hint` : undefined;
  const errorId = `${textareaId}-error`;
  const [text, setText] = useState(() => JSON.stringify(value, null, 2));
  const lastRef = useRef(value);
  const [draft, setDraft] = useState<"valid" | "syntax" | "shape">("valid");
  const [blurred, setBlurred] = useState(false);

  useEffect(() => {
    onValidityChange?.(draft === "valid");
  }, [draft, onValidityChange]);

  useEffect(() => {
    if (draft !== "valid") return;
    if (lastRef.current !== value) {
      lastRef.current = value;
      setText(JSON.stringify(value, null, 2));
    }
  }, [value, draft]);

  const handleChange = (next: string) => {
    setText(next);
    let parsed: unknown;
    try {
      parsed = JSON.parse(next);
    } catch {
      setDraft("syntax");
      return;
    }
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const object = parsed as Record<string, unknown>;
      lastRef.current = object;
      setDraft("valid");
      onChange(object);
    } else {
      setDraft("shape");
    }
  };

  const restore = () => {
    lastRef.current = value;
    setText(JSON.stringify(value, null, 2));
    setDraft("valid");
    setBlurred(false);
  };

  const errorMessage =
    draft === "syntax"
      ? t("cc-switch.form.rawJsonSyntaxError")
      : draft === "shape"
        ? t("cc-switch.form.rawJsonObjectError")
        : null;
  const showError = blurred && errorMessage;

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label htmlFor={textareaId}>{label ?? t("cc-switch.form.rawConfig")}</Label>
        {draft !== "valid" && (
          <Button type="button" variant="outline" size="xs" onClick={restore}>
            <RotateCcw className="size-3" aria-hidden="true" />
            {t("cc-switch.form.rawJsonRestore")}
          </Button>
        )}
      </div>
      {hint && (
        <p id={hintId} className="text-muted-foreground text-xs">
          {hint}
        </p>
      )}
      {children}
      <Textarea
        id={textareaId}
        className="min-h-56 font-mono text-xs"
        value={text}
        aria-invalid={draft !== "valid" ? true : undefined}
        aria-describedby={
          [showError ? errorId : null, hintId].filter(Boolean).join(" ") || undefined
        }
        onBlur={() => setBlurred(true)}
        onChange={(e) => handleChange(e.target.value)}
      />
      {showError && (
        <p id={errorId} role="alert" className="text-foreground flex items-start gap-1.5 text-xs">
          <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">{errorMessage}</span>
        </p>
      )}
    </div>
  );
}

interface RawTextEditorProps {
  value: string;
  onChange: (value: string) => void;
  label?: string;
  hint?: string;
  placeholder?: string;
  children?: ReactNode;
}

/// Raw text editor (TOML / YAML) with the same local-state strategy.
export function RawTextEditor({
  value,
  onChange,
  label,
  hint,
  placeholder,
  children,
}: RawTextEditorProps) {
  const { t } = useAppTranslation();
  const autoId = useId();
  const textareaId = `${autoId}-raw-text`;
  const hintId = hint ? `${textareaId}-hint` : undefined;
  const [text, setText] = useState(value);
  const lastRef = useRef(value);

  useEffect(() => {
    if (lastRef.current !== value) {
      lastRef.current = value;
      setText(value);
    }
  }, [value]);

  return (
    <div className="space-y-1.5">
      <Label htmlFor={textareaId}>{label ?? t("cc-switch.form.rawConfig")}</Label>
      {hint && (
        <p id={hintId} className="text-muted-foreground text-xs">
          {hint}
        </p>
      )}
      {children}
      <Textarea
        id={textareaId}
        className="min-h-56 font-mono text-xs"
        value={text}
        placeholder={placeholder}
        aria-describedby={hintId}
        onChange={(e) => {
          const next = e.target.value;
          setText(next);
          lastRef.current = next;
          onChange(next);
        }}
      />
    </div>
  );
}

/// Default body for the A0 placeholder forms: identity fields plus raw JSON.
///
/// It is the whole form for the 17 apps whose native fields land in later waves.
export function PlaceholderForm(props: AppFormProps) {
  const { t } = useAppTranslation();
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-4 @md:grid-cols-2">
        <NameField
          value={props.name}
          onChange={props.onNameChange}
          placeholder={t("cc-switch.form.namePlaceholder")}
        />
        <NotesField
          value={props.notes}
          onChange={props.onNotesChange}
          placeholder={t("cc-switch.form.notesPlaceholder")}
        />
      </div>
      <WebsiteField
        value={props.websiteUrl}
        onChange={props.onWebsiteUrlChange}
        placeholder={t("cc-switch.form.websitePlaceholder")}
      />
      <RawJsonEditor
        value={props.config}
        onChange={props.onConfigChange}
        onValidityChange={props.onConfigValidityChange}
      />
    </div>
  );
}
