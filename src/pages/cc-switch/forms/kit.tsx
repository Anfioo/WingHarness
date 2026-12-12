import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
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
import { cn } from "@/lib/utils";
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
  type = "text",
}: TextFieldProps) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        autoComplete={type === "password" ? "off" : undefined}
      />
      {hint && <p className="text-muted-foreground text-xs">{hint}</p>}
    </div>
  );
}

/// Provider display name.
export function NameField(props: Omit<TextFieldProps, "label" | "type">) {
  const { t } = useAppTranslation();
  return <TextField {...props} label={t("cc-switch.form.name")} />;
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
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id={id}>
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
      {hint && <p className="text-muted-foreground text-xs">{hint}</p>}
    </div>
  );
}

interface RawJsonEditorProps {
  value: Record<string, unknown>;
  onChange: (value: Record<string, unknown>) => void;
  label?: string;
  hint?: string;
  /// Extra controls rendered above the textarea.
  children?: ReactNode;
}

/// Raw JSON editor over a `settings_config` object.
///
/// Keeps local text so typing does not re-format under the cursor; only external
/// object changes replace the text.
export function RawJsonEditor({ value, onChange, label, hint, children }: RawJsonEditorProps) {
  const { t } = useAppTranslation();
  const [text, setText] = useState(() => JSON.stringify(value, null, 2));
  const lastRef = useRef(value);

  useEffect(() => {
    if (lastRef.current !== value) {
      lastRef.current = value;
      setText(JSON.stringify(value, null, 2));
    }
  }, [value]);

  return (
    <div className="space-y-1.5">
      <Label>{label ?? t("cc-switch.form.rawConfig")}</Label>
      {hint && <p className="text-muted-foreground text-xs">{hint}</p>}
      {children}
      <Textarea
        className={cn("min-h-56 font-mono text-xs")}
        value={text}
        onChange={(e) => {
          const next = e.target.value;
          setText(next);
          try {
            const parsed = JSON.parse(next);
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              lastRef.current = parsed;
              onChange(parsed as Record<string, unknown>);
            }
          } catch {
            // Ignore invalid JSON while the user is typing.
          }
        }}
      />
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
      <Label>{label ?? t("cc-switch.form.rawConfig")}</Label>
      {hint && <p className="text-muted-foreground text-xs">{hint}</p>}
      {children}
      <Textarea
        className={cn("min-h-56 font-mono text-xs")}
        value={text}
        placeholder={placeholder}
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
      <div className="grid grid-cols-2 gap-4">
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
      <RawJsonEditor value={props.config} onChange={props.onConfigChange} />
    </div>
  );
}
