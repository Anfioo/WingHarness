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

/// One choice covers both `type` and `wireApi`; Anthropic Messages has no
/// `wireApi`. Mirrors the backend's accepted combinations.
const API_FORMATS = [
  {
    id: "openai-completions",
    label: "OpenAI Chat Completions",
    type: "openai",
    wireApi: "completions",
  },
  { id: "openai-responses", label: "OpenAI Responses", type: "openai", wireApi: "responses" },
  { id: "anthropic", label: "Anthropic Messages", type: "anthropic" },
  {
    id: "azure-completions",
    label: "Azure OpenAI Chat Completions",
    type: "azure",
    wireApi: "completions",
  },
  { id: "azure-responses", label: "Azure OpenAI Responses", type: "azure", wireApi: "responses" },
] as const;

type ApiFormatId = (typeof API_FORMATS)[number]["id"];

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/// Reads the current format back, defaulting to Copilot's own openai/completions.
function apiFormatOf(provider: Record<string, unknown>): ApiFormatId {
  const type = str(provider.type) || "openai";
  if (type === "anthropic") return "anthropic";
  const responses = str(provider.wireApi) === "responses";
  if (type === "azure") return responses ? "azure-responses" : "azure-completions";
  return responses ? "openai-responses" : "openai-completions";
}

/// Switches the format, dropping `azure` and a stale websockets transport.
function applyApiFormat(provider: Record<string, unknown>, id: string): Record<string, unknown> {
  const format = API_FORMATS.find((item) => item.id === id);
  if (!format) return provider;
  const next: Record<string, unknown> = { ...provider, type: format.type };
  if ("wireApi" in format) {
    next.wireApi = format.wireApi;
  } else {
    delete next.wireApi;
  }
  if (format.type !== "azure") delete next.azure;
  if (next.wireApi !== "responses" && next.transport === "websockets") delete next.transport;
  return next;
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

/// GitHub Copilot CLI provider form.
///
/// A stored provider is a bring-your-own-model card `{ provider, models }`;
/// the backend projects it into `~/.copilot/providers.json`. The official
/// GitHub-login card is not offered here.
export function CopilotForm(props: AppFormProps) {
  const { t } = useAppTranslation();
  const { config, onConfigChange } = props;
  const provider = record(config.provider);
  const rows = modelRows(config);
  const {
    models: fetchedModels,
    loading: modelsLoading,
    error: modelsError,
    empty: modelsEmpty,
    fetch: fetchModels,
  } = useModelFetch(
    "copilot",
    () => ({
      id: "temp",
      name: props.name || "temp",
      settingsConfig: config,
    }),
    `${str(provider.baseUrl)}|${str(provider.apiKey)}|${apiFormatOf(provider)}`
  );

  const setProviderField = (key: string, value: string) =>
    onConfigChange(withProviderField(config, key, value));

  const setApiFormat = (id: string) => {
    const next = { ...config };
    const updated = applyApiFormat(provider, id);
    if (Object.keys(updated).length > 0) {
      next.provider = updated;
    } else {
      delete next.provider;
    }
    onConfigChange(next);
  };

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

      <p className="text-muted-foreground text-xs">
        {t(
          "cc-switch.form.copilotByokHint",
          "A bring-your-own-model provider. GitHub Copilot's own login is not configured here."
        )}
      </p>

      <SelectField
        label={t("cc-switch.form.apiProtocol", "API protocol")}
        value={apiFormatOf(provider)}
        onChange={setApiFormat}
        options={API_FORMATS.map((format) => ({ value: format.id, label: format.label }))}
      />

      <TextField
        label={t("cc-switch.form.baseUrl")}
        value={str(provider.baseUrl)}
        onChange={(value) => setProviderField("baseUrl", value)}
        placeholder="https://..."
      />

      <SecretField
        value={str(provider.apiKey)}
        onChange={(value) => setProviderField("apiKey", value)}
        placeholder="•••••••"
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
          "cc-switch.form.copilotRawHint",
          "The provider and model entries written to providers.json. Unknown fields are kept as written."
        )}
      />
    </div>
  );
}
