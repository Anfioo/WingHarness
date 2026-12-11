import { useAppTranslation } from "@/hooks/use-app-translation";
import { getTomlValue, setTomlValue } from "../codex-toml";
import { useModelFetch } from "../use-model-fetch";
import {
  ModelField,
  NameField,
  NotesField,
  RawJsonEditor,
  RawTextEditor,
  SecretField,
  TextField,
  WebsiteField,
} from "./kit";
import type { AppFormProps } from "./types";

const PROVIDER_SECTION = "model_providers.custom";

/// Codex provider form: config.toml plus auth.json.
///
/// Unlike Claude, the endpoint and model live in TOML text while the credential
/// lives in auth.json.
export function CodexForm(props: AppFormProps) {
  const { t } = useAppTranslation();
  const { config, onConfigChange } = props;

  const configText = typeof config.config === "string" ? config.config : "";
  const auth =
    config.auth && typeof config.auth === "object" && !Array.isArray(config.auth)
      ? (config.auth as Record<string, unknown>)
      : {};

  const setConfigText = (next: string) => onConfigChange({ ...config, config: next });
  const setAuthObject = (next: Record<string, unknown>) =>
    onConfigChange({ ...config, auth: next });

  // Editing endpoint/model fills Codex's required skeleton.
  const scaffold = (text: string): string => {
    let result = text;
    if (!getTomlValue(result, null, "model_provider")) {
      result = setTomlValue(result, null, "model_provider", "custom");
    }
    if (!getTomlValue(result, PROVIDER_SECTION, "wire_api")) {
      result = setTomlValue(result, PROVIDER_SECTION, "wire_api", "responses");
    }
    return result;
  };

  const baseUrl = getTomlValue(configText, PROVIDER_SECTION, "base_url");
  const model = getTomlValue(configText, null, "model");
  const apiKey = typeof auth.OPENAI_API_KEY === "string" ? auth.OPENAI_API_KEY : "";

  const setBaseUrl = (value: string) =>
    setConfigText(scaffold(setTomlValue(configText, PROVIDER_SECTION, "base_url", value)));
  const setModel = (value: string) => setConfigText(setTomlValue(configText, null, "model", value));

  const {
    models,
    loading: modelsLoading,
    fetch: fetchModels,
  } = useModelFetch("codex", () => ({
    id: "temp",
    name: props.name || "temp",
    settingsConfig: config,
  }));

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

      <SecretField
        value={apiKey}
        onChange={(value) => setAuthObject({ ...auth, OPENAI_API_KEY: value })}
        placeholder="•••••••"
        hint={t("cc-switch.form.codexApiKeyHint")}
      />

      <TextField
        label={t("cc-switch.form.apiRequestUrl")}
        value={baseUrl}
        onChange={setBaseUrl}
        placeholder="https://.../v1"
        hint={t("cc-switch.form.apiRequestUrlHint")}
      />

      <div className="space-y-1.5">
        <p className="text-sm font-medium">{t("cc-switch.form.defaultModel")}</p>
        <ModelField
          value={model}
          onChange={setModel}
          placeholder="gpt-5"
          models={models}
          loading={modelsLoading}
          onFetch={fetchModels}
        />
        <p className="text-muted-foreground text-xs">{t("cc-switch.form.defaultModelHint")}</p>
      </div>

      <RawTextEditor
        value={configText}
        onChange={setConfigText}
        label={t("cc-switch.form.configToml")}
        hint={t("cc-switch.form.configTomlHint")}
        placeholder={
          'model_provider = "custom"\nmodel = "gpt-5"\n\n[model_providers.custom]\nbase_url = "https://..."\nwire_api = "responses"'
        }
      />

      <RawJsonEditor
        value={auth}
        onChange={setAuthObject}
        label={t("cc-switch.form.authJson")}
        hint={t("cc-switch.form.authJsonHint")}
      />
    </div>
  );
}
