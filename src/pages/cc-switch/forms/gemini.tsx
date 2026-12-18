import { useAppTranslation } from "@/hooks/use-app-translation";
import { useModelFetch } from "../use-model-fetch";
import {
  ModelField,
  NameField,
  NotesField,
  RawJsonEditor,
  SecretField,
  TextField,
  WebsiteField,
} from "./kit";
import type { AppFormProps } from "./types";

/// Stable empty object so the raw editor's identity check does not reset its text.
const EMPTY_OBJECT: Record<string, unknown> = {};

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : EMPTY_OBJECT;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/// Writes an env key: a non-empty value sets it, an empty one removes it.
function withEnvKey(
  config: Record<string, unknown>,
  key: string,
  value: string
): Record<string, unknown> {
  const next = { ...asObject(config.env) };
  if (value) next[key] = value;
  else delete next[key];
  const out = { ...config };
  if (Object.keys(next).length === 0) delete out.env;
  else out.env = next;
  return out;
}

/// Writes the model into both files the switch touches: `GEMINI_MODEL` in `.env`
/// and `model.name` in settings.json.
function withModel(config: Record<string, unknown>, value: string): Record<string, unknown> {
  const out = withEnvKey(config, "GEMINI_MODEL", value);
  const settings = { ...asObject(out.config) };
  const model = { ...asObject(settings.model) };
  if (value) model.name = value;
  else delete model.name;
  if (Object.keys(model).length === 0) delete settings.model;
  else settings.model = model;
  if (Object.keys(settings).length === 0) delete out.config;
  else out.config = settings;
  return out;
}

/// Gemini CLI provider form: `.env` credentials plus the settings.json fragment.
export function GeminiForm(props: AppFormProps) {
  const { t } = useAppTranslation();
  const { config, onConfigChange } = props;

  const env = asObject(config.env);
  const settings = asObject(config.config);
  const model = str(asObject(settings.model).name) || str(env.GEMINI_MODEL);
  const {
    models: fetchedModels,
    loading: modelsLoading,
    error: modelsError,
    empty: modelsEmpty,
    fetch: fetchModels,
  } = useModelFetch(
    "gemini",
    () => ({
      id: "temp",
      name: props.name || "temp",
      settingsConfig: config,
    }),
    `${str(env.GOOGLE_GEMINI_BASE_URL)}|${str(env.GEMINI_API_KEY)}`
  );

  const setEnv = (key: string, value: string) =>
    onConfigChange(withEnvKey(config, key, value.trim()));
  const setModel = (value: string) => onConfigChange(withModel(config, value.trim()));
  const setSettings = (next: Record<string, unknown>) => {
    const out = { ...config };
    if (Object.keys(next).length === 0) delete out.config;
    else out.config = next;
    onConfigChange(out);
  };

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

      <SecretField
        value={str(env.GEMINI_API_KEY)}
        onChange={(value) => setEnv("GEMINI_API_KEY", value)}
        placeholder="•••••••"
      />

      <TextField
        label={t("cc-switch.form.baseUrl")}
        value={str(env.GOOGLE_GEMINI_BASE_URL)}
        onChange={(value) => setEnv("GOOGLE_GEMINI_BASE_URL", value)}
        placeholder="https://generativelanguage.googleapis.com"
      />

      <div className="space-y-1.5">
        <p className="text-sm font-medium">{t("cc-switch.form.defaultModel")}</p>
        <ModelField
          value={model}
          onChange={setModel}
          placeholder="gemini-2.5-pro"
          label={t("cc-switch.form.defaultModel")}
          models={fetchedModels}
          loading={modelsLoading}
          error={modelsError}
          empty={modelsEmpty}
          onFetch={fetchModels}
        />
      </div>

      <RawJsonEditor
        value={settings}
        onChange={setSettings}
        onValidityChange={props.onConfigValidityChange}
        hint={t("cc-switch.form.geminiRawHint", {
          defaultValue: "Only model.name is written to settings.json on switch.",
        })}
      />
    </div>
  );
}
