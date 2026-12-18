import { useAppTranslation } from "@/hooks/use-app-translation";
import { NameField, NotesField, RawJsonEditor, SecretField, TextField, WebsiteField } from "./kit";
import type { AppFormProps } from "./types";

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/// Writes one field, removing the key when the value is empty.
function withField(
  config: Record<string, unknown>,
  key: string,
  value: string
): Record<string, unknown> {
  const next = { ...config };
  if (value) {
    next[key] = value;
  } else {
    delete next[key];
  }
  return next;
}

/// CodeBuddy provider form.
///
/// One provider is one `models.json` entry: `name`, `vendor`, the full Chat
/// Completions `url` and `apiKey`. Capability flags and token limits stay in
/// the raw editor.
export function CodeBuddyForm(props: AppFormProps) {
  const { t } = useAppTranslation();
  const { config, onConfigChange } = props;

  // The entry name is what CodeBuddy shows, so it follows the card name.
  const setName = (value: string) => {
    props.onNameChange(value);
    onConfigChange(withField(config, "name", value));
  };

  const setField = (key: string, value: string) => onConfigChange(withField(config, key, value));

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-4 @md:grid-cols-2">
        <NameField
          value={props.name}
          onChange={setName}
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

      <p className="text-muted-foreground text-xs">
        {t(
          "cc-switch.form.codebuddySingleEntryHint",
          "One provider is one models.json entry. The entry ID is the provider ID CodeBuddy uses as the model name."
        )}
      </p>

      <TextField
        label={t("cc-switch.form.baseUrl")}
        value={str(config.url)}
        onChange={(value) => setField("url", value)}
        placeholder="https://api.example.com/v1/chat/completions"
        hint={t(
          "cc-switch.form.codebuddyUrlHint",
          "Full Chat Completions endpoint, including /chat/completions."
        )}
      />

      <SecretField
        value={str(config.apiKey)}
        onChange={(value) => setField("apiKey", value)}
        placeholder="•••••••"
      />

      <TextField
        label={t("cc-switch.form.vendor", "Vendor")}
        value={str(config.vendor)}
        onChange={(value) => setField("vendor", value)}
        placeholder="DeepSeek"
        hint={t(
          "cc-switch.form.codebuddyVendorHint",
          "Vendor label CodeBuddy shows next to the model ID."
        )}
      />

      <RawJsonEditor
        value={config}
        onChange={onConfigChange}
        onValidityChange={props.onConfigValidityChange}
        hint={t(
          "cc-switch.form.codebuddyRawHint",
          "The whole models.json entry. Unknown fields are kept as written."
        )}
      />
    </div>
  );
}
