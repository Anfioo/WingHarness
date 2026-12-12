import { useEffect, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { FetchModelsButton } from "../fetch-models-button";
import {
  NameField,
  NotesField,
  RawJsonEditor,
  SecretField,
  SelectField,
  TextField,
  WebsiteField,
} from "./kit";
import type { AppFormProps } from "./types";

/// Wire protocols Kimi Code accepts for a provider.
const PROVIDER_TYPES = [
  { value: "kimi", label: "Kimi" },
  { value: "openai", label: "OpenAI Chat Completions" },
  { value: "openai_responses", label: "OpenAI Responses" },
  { value: "anthropic", label: "Anthropic Messages" },
  { value: "google-genai", label: "Google Generative AI" },
  { value: "vertexai", label: "Google Vertex AI" },
];

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/// Writes one provider field, removing the key when the value is empty.
function withProviderField(
  config: Record<string, unknown>,
  key: string,
  value: string
): Record<string, unknown> {
  const provider = { ...record(config.provider) };
  if (value) {
    provider[key] = value;
  } else {
    delete provider[key];
  }
  const next = { ...config };
  if (Object.keys(provider).length > 0) {
    next.provider = provider;
  } else {
    delete next.provider;
  }
  return next;
}

type ModelMap = Record<string, Record<string, unknown>>;

function modelsMap(config: Record<string, unknown>): ModelMap {
  const out: ModelMap = {};
  for (const [id, value] of Object.entries(record(config.models))) {
    out[id] = { ...record(value) };
  }
  return out;
}

function withModels(config: Record<string, unknown>, models: ModelMap): Record<string, unknown> {
  const next = { ...config };
  if (Object.keys(models).length > 0) {
    next.models = models;
  } else {
    delete next.models;
  }
  return next;
}

/// Model key input over an object key: the rename is committed on blur so the
/// row is not remounted (and the input not blurred) on every keystroke.
function ModelKeyInput({
  value,
  onRename,
  placeholder,
}: {
  value: string;
  onRename: (value: string) => boolean;
  placeholder: string;
}) {
  const [text, setText] = useState(value);

  useEffect(() => {
    setText(value);
  }, [value]);

  return (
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
      autoComplete="off"
    />
  );
}

/// Kimi Code provider form.
///
/// A stored provider is `{ provider: { type, base_url, api_key, ... },
/// models: { <key>: { model, display_name, ... } } }`. The backend projection
/// stamps each model row with the provider id, so this form never writes it.
export function KimiForm(props: AppFormProps) {
  const { t } = useAppTranslation();
  const { config, onConfigChange } = props;
  const provider = record(config.provider);
  const models = modelsMap(config);

  const setProviderField = (key: string, value: string) =>
    onConfigChange(withProviderField(config, key, value));

  const renameModel = (from: string, to: string): boolean => {
    if (from === to || !to || to in models) return false;
    const next: ModelMap = {};
    for (const [id, value] of Object.entries(models)) {
      next[id === from ? to : id] = value;
    }
    onConfigChange(withModels(config, next));
    return true;
  };

  const updateModel = (id: string, key: string, value: string) => {
    const next = modelsMap(config);
    const row = { ...next[id] };
    if (value) {
      row[key] = value;
    } else {
      delete row[key];
    }
    next[id] = row;
    onConfigChange(withModels(config, next));
  };

  const addModel = () => {
    const next = modelsMap(config);
    let index = Object.keys(next).length + 1;
    let key = `model-${index}`;
    while (key in next) {
      index += 1;
      key = `model-${index}`;
    }
    next[key] = {};
    onConfigChange(withModels(config, next));
  };

  const addFetchedModel = (id: string) => {
    if (id in models) return;
    const next = modelsMap(config);
    next[id] = { model: id, display_name: id };
    onConfigChange(withModels(config, next));
  };

  const removeModel = (id: string) => {
    const next = modelsMap(config);
    delete next[id];
    onConfigChange(withModels(config, next));
  };

  const type = str(provider.type);
  const typeOptions =
    type && !PROVIDER_TYPES.some((option) => option.value === type)
      ? [...PROVIDER_TYPES, { value: type, label: type }]
      : PROVIDER_TYPES;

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

      <SelectField
        label={t("cc-switch.form.providerType", "Provider type")}
        value={type}
        onChange={(value) => setProviderField("type", value)}
        options={typeOptions}
        placeholder={t("cc-switch.form.providerTypePlaceholder", "Choose a protocol")}
        hint={t(
          "cc-switch.form.kimiTypeHint",
          "The wire protocol Kimi Code uses for this provider."
        )}
      />

      <TextField
        label={t("cc-switch.form.baseUrl")}
        value={str(provider.base_url)}
        onChange={(value) => setProviderField("base_url", value)}
        placeholder="https://..."
      />

      <SecretField
        value={str(provider.api_key)}
        onChange={(value) => setProviderField("api_key", value)}
        placeholder="•••••••"
      />

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <Label>{t("cc-switch.form.models", "Models")}</Label>
          <div className="flex items-center gap-2">
            <FetchModelsButton
              app="kimi"
              buildProvider={() => ({
                id: "temp",
                name: props.name || "temp",
                settingsConfig: config,
              })}
              existing={Object.keys(models)}
              onPick={addFetchedModel}
            />
            <Button type="button" variant="outline" size="sm" onClick={addModel}>
              <Plus className="size-4" />
              {t("cc-switch.form.addModel", "Add model")}
            </Button>
          </div>
        </div>
        {Object.keys(models).length === 0 ? (
          <p className="text-muted-foreground text-xs">
            {t("cc-switch.form.modelsEmpty", "No models yet.")}
          </p>
        ) : (
          <div className="space-y-2">
            {Object.entries(models).map(([id, model]) => (
              <div key={id} className="grid grid-cols-[1fr_1fr_1fr_auto] items-center gap-2">
                <ModelKeyInput
                  value={id}
                  onRename={(value) => renameModel(id, value)}
                  placeholder={t("cc-switch.form.modelKey", "Model key")}
                />
                <Input
                  value={str(model.model)}
                  onChange={(event) => updateModel(id, "model", event.target.value)}
                  placeholder={t("cc-switch.form.modelId", "Model ID")}
                  autoComplete="off"
                />
                <Input
                  value={str(model.display_name)}
                  onChange={(event) => updateModel(id, "display_name", event.target.value)}
                  placeholder={t("cc-switch.form.modelName", "Display name")}
                  autoComplete="off"
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={() => removeModel(id)}
                  aria-label={t("cc-switch.form.removeModel", "Remove model")}
                >
                  <Trash2 className="size-4" />
                </Button>
              </div>
            ))}
          </div>
        )}
        <p className="text-muted-foreground text-xs">
          {t(
            "cc-switch.form.modelsHint",
            "One row per model. Fields this form does not show are kept in the raw configuration."
          )}
        </p>
      </div>

      <RawJsonEditor
        value={config}
        onChange={onConfigChange}
        hint={t(
          "cc-switch.form.kimiRawHint",
          "The provider and its models as written to config.toml. Unknown fields are kept as written."
        )}
      />
    </div>
  );
}
