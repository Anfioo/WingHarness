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
  SelectField,
  TextField,
  WebsiteField,
} from "./kit";
import type { AppFormProps } from "./types";

const PROVIDER_SECTION = "model_providers.custom";

/// Select value that clears the TOML key; Radix forbids an empty item value.
const UNSET = "__unset__";

const WIRE_API_VALUES = ["responses", "chat"] as const;
const REASONING_EFFORT_VALUES = ["low", "medium", "high"] as const;

const EMPTY_OBJECT: Record<string, unknown> = {};

/// Adds the current value to the known list so an unknown value stays selectable.
function optionsWith(known: readonly string[], current: string) {
  const values: string[] = [...known];
  return current && !values.includes(current) ? [...values, current] : values;
}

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
      : EMPTY_OBJECT;

  const setConfigText = (next: string) => {
    const out = { ...config };
    if (next) out.config = next;
    else delete out.config;
    onConfigChange(out);
  };
  const setAuthObject = (next: Record<string, unknown>) => {
    const out = { ...config };
    if (Object.keys(next).length === 0) delete out.auth;
    else out.auth = next;
    onConfigChange(out);
  };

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
  const wireApi = getTomlValue(configText, PROVIDER_SECTION, "wire_api") || "responses";
  const reasoningEffort = getTomlValue(configText, null, "model_reasoning_effort");
  const planReasoningEffort = getTomlValue(configText, null, "plan_mode_reasoning_effort");

  const setBaseUrl = (value: string) =>
    setConfigText(scaffold(setTomlValue(configText, PROVIDER_SECTION, "base_url", value)));
  const setModel = (value: string) => setConfigText(setTomlValue(configText, null, "model", value));
  const setWireApi = (value: string) =>
    setConfigText(scaffold(setTomlValue(configText, PROVIDER_SECTION, "wire_api", value)));
  const setReasoningEffort = (key: string, value: string) =>
    setConfigText(setTomlValue(configText, null, key, value === UNSET ? "" : value));
  const setApiKey = (value: string) => {
    const next = { ...auth };
    if (value.trim()) next.OPENAI_API_KEY = value.trim();
    else delete next.OPENAI_API_KEY;
    setAuthObject(next);
  };

  const {
    models,
    loading: modelsLoading,
    error: modelsError,
    empty: modelsEmpty,
    fetch: fetchModels,
  } = useModelFetch(
    "codex",
    () => ({
      id: "temp",
      name: props.name || "temp",
      settingsConfig: config,
    }),
    `${baseUrl}|${apiKey}|${wireApi}`
  );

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

      {props.configSlot ?? (
        <>
          <SecretField
            value={apiKey}
            onChange={setApiKey}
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
              label={t("cc-switch.form.defaultModel")}
              models={models}
              loading={modelsLoading}
              error={modelsError}
              empty={modelsEmpty}
              onFetch={fetchModels}
            />
            <p className="text-muted-foreground text-xs">{t("cc-switch.form.defaultModelHint")}</p>
          </div>

          <div className="grid grid-cols-1 gap-4 @md:grid-cols-2">
            <SelectField
              label={t("cc-switch.form.wireApi", { defaultValue: "Wire API" })}
              value={wireApi}
              onChange={setWireApi}
              options={optionsWith(WIRE_API_VALUES, wireApi).map((value) => ({
                value,
                label: value,
              }))}
              hint={t("cc-switch.form.wireApiHint", {
                defaultValue: "Protocol Codex uses when talking to this endpoint.",
              })}
            />
            <SelectField
              label={t("cc-switch.form.reasoningEffort", { defaultValue: "Reasoning effort" })}
              value={reasoningEffort || UNSET}
              onChange={(value) => setReasoningEffort("model_reasoning_effort", value)}
              options={[
                {
                  value: UNSET,
                  label: t("cc-switch.form.defaultOption", { defaultValue: "Default" }),
                },
                ...optionsWith(REASONING_EFFORT_VALUES, reasoningEffort).map((value) => ({
                  value,
                  label: value,
                })),
              ]}
              hint={t("cc-switch.form.reasoningEffortHint", {
                defaultValue: "Leave on Default to use Codex's built-in effort.",
              })}
            />
            <SelectField
              label={t("cc-switch.form.planModeReasoningEffort", {
                defaultValue: "Plan mode reasoning effort",
              })}
              value={planReasoningEffort || UNSET}
              onChange={(value) => setReasoningEffort("plan_mode_reasoning_effort", value)}
              options={[
                {
                  value: UNSET,
                  label: t("cc-switch.form.defaultOption", { defaultValue: "Default" }),
                },
                ...optionsWith(REASONING_EFFORT_VALUES, planReasoningEffort).map((value) => ({
                  value,
                  label: value,
                })),
              ]}
              hint={t("cc-switch.form.planModeReasoningEffortHint", {
                defaultValue: "Applied while Codex plans; Default follows the model.",
              })}
            />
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
            onValidityChange={props.onConfigValidityChange}
            label={t("cc-switch.form.authJson")}
            hint={t("cc-switch.form.authJsonHint")}
          />
        </>
      )}
    </div>
  );
}
