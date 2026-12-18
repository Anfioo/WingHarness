import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { FetchModelsButton, ModelFetchStatus } from "../fetch-models-button";
import { useModelFetch } from "../use-model-fetch";
import {
  ModelIdField,
  NameField,
  NotesField,
  RawJsonEditor,
  SecretField,
  SelectField,
  TextField,
  WebsiteField,
} from "./kit";
import type { AppFormProps } from "./types";

/// Provider APIs Oh My Pi enumerates; one unknown value makes omp drop every
/// custom provider, so the list mirrors the backend's whitelist.
const API_PROTOCOLS = [
  { value: "openai-completions", label: "OpenAI Chat Completions" },
  { value: "openai-responses", label: "OpenAI Responses" },
  { value: "openai-codex-responses", label: "OpenAI Codex Responses" },
  { value: "azure-openai-responses", label: "Azure OpenAI Responses" },
  { value: "anthropic-messages", label: "Anthropic Messages" },
  { value: "bedrock-converse-stream", label: "Amazon Bedrock" },
  { value: "google-generative-ai", label: "Google Generative AI" },
  { value: "google-gemini-cli", label: "Google Gemini CLI" },
  { value: "google-vertex", label: "Google Vertex" },
  { value: "openrouter-decisions", label: "OpenRouter Decisions" },
  { value: "openai-decisions", label: "OpenAI Decisions" },
  { value: "workers-ai-systemone", label: "Workers AI System One" },
  { value: "typesafe", label: "TypeSafe" },
];

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/// Writes one top-level field, removing the key when the value is empty.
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

/// Model rows are objects; unknown per-model fields survive an edit.
function modelRows(config: Record<string, unknown>): Record<string, unknown>[] {
  const raw = config.models;
  return Array.isArray(raw) ? raw.map(record) : [];
}

function withRows(
  config: Record<string, unknown>,
  rows: Record<string, unknown>[]
): Record<string, unknown> {
  const next = { ...config };
  if (rows.length > 0) {
    next.models = rows;
  } else {
    delete next.models;
  }
  return next;
}

/// Oh My Pi provider form.
///
/// The node lives under `providers.<id>` in `~/.omp/agent/models.yml` and uses
/// omp's native camelCase fields; this form edits the node as JSON.
export function OmpForm(props: AppFormProps) {
  const { t } = useAppTranslation();
  const { config, onConfigChange } = props;
  const rows = modelRows(config);
  const {
    models: fetchedModels,
    loading: modelsLoading,
    error: modelsError,
    empty: modelsEmpty,
    fetch: fetchModels,
  } = useModelFetch(
    "omp",
    () => ({
      id: "temp",
      name: props.name || "temp",
      settingsConfig: config,
    }),
    `${str(config.baseUrl)}|${str(config.apiKey)}|${str(config.api)}`
  );

  const setField = (key: string, value: string) => onConfigChange(withField(config, key, value));

  const updateRow = (index: number, key: string, value: string) => {
    const next = modelRows(config);
    const row = { ...next[index] };
    if (value) {
      row[key] = value;
    } else {
      delete row[key];
    }
    next[index] = row;
    onConfigChange(withRows(config, next));
  };

  const addRow = () => onConfigChange(withRows(config, [...modelRows(config), {}]));

  const removeRow = (index: number) =>
    onConfigChange(
      withRows(
        config,
        modelRows(config).filter((_, i) => i !== index)
      )
    );

  const api = str(config.api);
  const apiOptions =
    api && !API_PROTOCOLS.some((option) => option.value === api)
      ? [...API_PROTOCOLS, { value: api, label: api }]
      : API_PROTOCOLS;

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

      <TextField
        label={t("cc-switch.form.baseUrl")}
        value={str(config.baseUrl)}
        onChange={(value) => setField("baseUrl", value)}
        placeholder="https://..."
      />

      <SecretField
        value={str(config.apiKey)}
        onChange={(value) => setField("apiKey", value)}
        placeholder="•••••••"
        hint={t(
          "cc-switch.form.ompApiKeyHint",
          "A plain key or an $ENV reference is kept as written and resolved by Oh My Pi."
        )}
      />

      <SelectField
        label={t("cc-switch.form.apiProtocol", "API protocol")}
        value={api}
        onChange={(value) => setField("api", value)}
        options={apiOptions}
        placeholder={t("cc-switch.form.apiProtocolPlaceholder", "Choose a protocol")}
        hint={t(
          "cc-switch.form.ompApiHint",
          "Oh My Pi rejects the whole models file when one provider names an unknown API."
        )}
      />

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <Label>{t("cc-switch.form.models", "Models")}</Label>
          <div className="flex items-center gap-2">
            <FetchModelsButton loading={modelsLoading} onFetch={fetchModels} />
            <Button type="button" variant="outline" size="sm" onClick={addRow}>
              <Plus className="size-4" />
              {t("cc-switch.form.addModel", "Add model")}
            </Button>
          </div>
        </div>
        <ModelFetchStatus
          loading={modelsLoading}
          error={modelsError}
          empty={modelsEmpty}
          onRetry={fetchModels}
        />
        {rows.length === 0 ? (
          <p className="text-muted-foreground text-xs">
            {t("cc-switch.form.modelsEmpty", "No models yet.")}
          </p>
        ) : (
          <div className="space-y-2">
            {rows.map((model, index) => (
              <div
                key={index}
                className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 @md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]"
              >
                <ModelIdField
                  value={str(model.id)}
                  onChange={(value) => updateRow(index, "id", value)}
                  placeholder={t("cc-switch.form.modelId", "Model ID")}
                  label={t("cc-switch.form.rowField", {
                    field: t("cc-switch.form.modelId", "Model ID"),
                    index: index + 1,
                  })}
                  models={fetchedModels}
                />
                <Input
                  value={str(model.name)}
                  onChange={(event) => updateRow(index, "name", event.target.value)}
                  placeholder={t("cc-switch.form.modelName", "Display name")}
                  aria-label={t("cc-switch.form.rowField", {
                    field: t("cc-switch.form.modelName", "Display name"),
                    index: index + 1,
                  })}
                  className="col-span-2 @md:col-span-1"
                  autoComplete="off"
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="col-start-2 row-start-1 @md:col-start-3 @md:row-start-1"
                  onClick={() => removeRow(index)}
                  aria-label={t("cc-switch.form.rowField", {
                    field: t("cc-switch.form.removeModel", "Remove model"),
                    index: index + 1,
                  })}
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
        onValidityChange={props.onConfigValidityChange}
        hint={t(
          "cc-switch.form.ompRawHint",
          "The provider node written to models.yml. Unknown fields are kept as written."
        )}
      />
    </div>
  );
}
