import { useAppTranslation } from "@/hooks/use-app-translation";
import { useModelFetch } from "../use-model-fetch";
import { getTomlValue, setTomlValue } from "../codex-toml";
import {
  ModelField,
  NameField,
  NotesField,
  RawTextEditor,
  SecretField,
  TextField,
  WebsiteField,
} from "./kit";
import type { AppFormProps } from "./types";

/// Profile a brand-new provider is seeded with before the user picks a model.
const DEFAULT_PROFILE = "grok-4.7";

const MODEL_SECTION_RE = /^\s*\[(model\.[^\]]+)\]\s*$/;

interface ModelSection {
  /// Profile name (the table key without quotes).
  name: string;
  /// Literal emitted between brackets, e.g. `model."grok-4.5"`.
  section: string;
}

/// Lists every `[model.<name>]` table in a config.toml text.
function modelSections(text: string): ModelSection[] {
  const out: ModelSection[] = [];
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(MODEL_SECTION_RE);
    if (!match) continue;
    const section = match[1].trim();
    let name = section.slice("model.".length).trim();
    if (
      (name.startsWith('"') && name.endsWith('"')) ||
      (name.startsWith("'") && name.endsWith("'"))
    ) {
      name = name.slice(1, -1);
    }
    if (name) out.push({ name, section });
  }
  return out;
}

interface GrokFields {
  profile: string;
  section: string;
  model: string;
  baseUrl: string;
  apiKey: string;
}

/// Reads the selected model table (`models.default`, else the only table).
function readFields(text: string): GrokFields {
  const defaultName = getTomlValue(text, "models", "default").trim();
  const tables = modelSections(text);
  const chosen =
    tables.find((table) => table.name === defaultName) ?? (tables.length === 1 ? tables[0] : null);
  const profile = chosen?.name ?? defaultName;
  const section = chosen?.section ?? (profile ? `model."${profile}"` : "");
  return {
    profile,
    section,
    model: section ? getTomlValue(text, section, "model") : "",
    baseUrl: section ? getTomlValue(text, section, "base_url") : "",
    apiKey: section ? getTomlValue(text, section, "api_key") : "",
  };
}

/// Writes the structured fields back, keeping every other section untouched.
function applyFields(
  text: string,
  values: { model: string; baseUrl: string; apiKey: string; name: string }
): string {
  const current = readFields(text);
  const model = values.model.trim();
  const profile = current.profile.trim() || model || DEFAULT_PROFILE;
  const section = current.section || `model."${profile}"`;

  let next = setTomlValue(text, "models", "default", profile);
  next = setTomlValue(next, section, "model", model);
  next = setTomlValue(next, section, "base_url", values.baseUrl.trim());
  next = setTomlValue(next, section, "name", values.name.trim() || profile);
  next = setTomlValue(next, section, "api_key", values.apiKey.trim());
  return next;
}

/// Grok Build provider form: config.toml with the selected model table.
export function GrokForm(props: AppFormProps) {
  const { t } = useAppTranslation();
  const { config, onConfigChange } = props;

  const configText = typeof config.config === "string" ? config.config : "";
  const fields = readFields(configText);
  const {
    models: fetchedModels,
    loading: modelsLoading,
    error: modelsError,
    empty: modelsEmpty,
    fetch: fetchModels,
  } = useModelFetch(
    "grokbuild",
    () => ({
      id: "temp",
      name: props.name || "temp",
      settingsConfig: config,
    }),
    `${fields.baseUrl}|${fields.apiKey}|${fields.profile}`
  );

  const setConfigText = (next: string) => {
    const out = { ...config };
    if (next) out.config = next;
    else delete out.config;
    onConfigChange(out);
  };
  const apply = (patch: Partial<{ model: string; baseUrl: string; apiKey: string }>) =>
    setConfigText(
      applyFields(configText, {
        model: fields.model || fields.profile,
        baseUrl: fields.baseUrl,
        apiKey: fields.apiKey,
        name: props.name,
        ...patch,
      })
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

      <SecretField
        value={fields.apiKey}
        onChange={(value) => apply({ apiKey: value })}
        placeholder="•••••••"
      />

      <TextField
        label={t("cc-switch.form.baseUrl")}
        value={fields.baseUrl}
        onChange={(value) => apply({ baseUrl: value })}
        placeholder="https://api.x.ai/v1"
      />

      <div className="space-y-1.5">
        <p className="text-sm font-medium">{t("cc-switch.form.defaultModel")}</p>
        <ModelField
          value={fields.model || fields.profile}
          onChange={(value) => apply({ model: value })}
          placeholder="grok-4.5"
          label={t("cc-switch.form.defaultModel")}
          models={fetchedModels}
          loading={modelsLoading}
          error={modelsError}
          empty={modelsEmpty}
          onFetch={fetchModels}
        />
      </div>

      <RawTextEditor
        value={configText}
        onChange={setConfigText}
        label={t("cc-switch.form.configToml")}
        hint={t("cc-switch.form.grokRawHint", {
          defaultValue:
            "models.default and its model table follow the provider; the rest stays global.",
        })}
        placeholder={
          '[models]\ndefault = "grok-4.5"\n\n[model."grok-4.5"]\nmodel = "grok-4.5"\nbase_url = "https://api.x.ai/v1"\nname = "Grok"\napi_key = "..."'
        }
      />
    </div>
  );
}
