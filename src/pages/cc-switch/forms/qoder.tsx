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

/// API protocols Qoder accepts for a provider.
const PROTOCOLS = [
  { value: "openai", label: "OpenAI Chat Completions" },
  { value: "openai-responses", label: "OpenAI Responses" },
  { value: "anthropic", label: "Anthropic Messages" },
];

const AUTH_TYPES = [
  { value: "bearer", label: "Bearer token" },
  { value: "api-key", label: "API key (x-api-key)" },
];

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/// Fills the defaults Qoder expects on a new provider node.
function withProviderDefaults(config: Record<string, unknown>): Record<string, unknown> {
  const next = { ...config };
  if (!str(next.type)) next.type = "openai-compatible";
  if (!str(next.protocol)) next.protocol = "openai";
  if (!str(next.authType)) {
    next.authType = next.protocol === "anthropic" ? "api-key" : "bearer";
  }
  return next;
}

/// Writes one provider field, removing the key when the value is empty.
function withField(
  config: Record<string, unknown>,
  key: string,
  value: string
): Record<string, unknown> {
  const next = withProviderDefaults(config);
  if (value) {
    next[key] = value;
  } else {
    delete next[key];
  }
  return next;
}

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

/// Qoder CLI provider form.
///
/// The active edition (global or China) is chosen on the settings page; this
/// form only writes `providers.<id>`. The backend points `model.name` at the
/// provider when it is switched.
export function QoderForm(props: AppFormProps) {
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
    "qoder",
    () => ({
      id: "temp",
      name: props.name || "temp",
      settingsConfig: config,
    }),
    `${str(config.baseUrl)}|${str(config.apiKey)}|${str(config.protocol) || "openai"}|${str(config.authType) || (str(config.protocol) === "anthropic" ? "api-key" : "bearer")}`
  );
  const protocol = str(config.protocol) || "openai";
  const authType = str(config.authType) || (protocol === "anthropic" ? "api-key" : "bearer");

  const setField = (key: string, value: string) => onConfigChange(withField(config, key, value));

  const setProtocol = (value: string) =>
    onConfigChange({
      ...withProviderDefaults(config),
      protocol: value,
      authType: value === "anthropic" ? "api-key" : "bearer",
    });

  const setAuthType = (value: string) =>
    onConfigChange({ ...withProviderDefaults(config), authType: value });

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
        modelRows(config).filter((_, position) => position !== index)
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
          "cc-switch.form.qoderEditionHint",
          "The Qoder edition (global or China) is selected on the settings page."
        )}
      </p>

      <div className="grid grid-cols-1 gap-4 @md:grid-cols-2">
        <SelectField
          label={t("cc-switch.form.apiProtocol")}
          value={protocol}
          onChange={setProtocol}
          options={PROTOCOLS}
          placeholder={t("cc-switch.form.apiProtocolPlaceholder")}
        />
        <SelectField
          label={t("cc-switch.form.authType", "Auth type")}
          value={authType}
          onChange={setAuthType}
          options={AUTH_TYPES}
        />
      </div>

      <TextField
        label={t("cc-switch.form.baseUrl")}
        value={str(config.baseUrl)}
        onChange={(value) => setField("baseUrl", value)}
        placeholder="https://api.example.com/v1"
        hint={t(
          "cc-switch.form.qoderUrlHint",
          "Base URL written to providers.<id> in settings.json."
        )}
      />

      <SecretField
        value={str(config.apiKey)}
        onChange={(value) => setField("apiKey", value)}
        placeholder="•••••••"
      />

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <Label>{t("cc-switch.form.models")}</Label>
          <div className="flex items-center gap-2">
            <FetchModelsButton loading={modelsLoading} onFetch={fetchModels} />
            <Button type="button" variant="outline" size="sm" onClick={addRow}>
              <Plus className="size-4" />
              {t("cc-switch.form.addModel")}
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
          <p className="text-muted-foreground text-xs">{t("cc-switch.form.modelsEmpty")}</p>
        ) : (
          <div className="space-y-2">
            {rows.map((row, index) => (
              <div
                key={index}
                className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 @md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]"
              >
                <ModelIdField
                  value={str(row.model)}
                  onChange={(value) => updateRow(index, "model", value)}
                  placeholder={t("cc-switch.form.modelId")}
                  label={t("cc-switch.form.rowField", {
                    field: t("cc-switch.form.modelId"),
                    index: index + 1,
                  })}
                  models={fetchedModels}
                />
                <Input
                  value={str(row.displayName)}
                  onChange={(event) => updateRow(index, "displayName", event.target.value)}
                  placeholder={t("cc-switch.form.modelName")}
                  aria-label={t("cc-switch.form.rowField", {
                    field: t("cc-switch.form.modelName"),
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
                    field: t("cc-switch.form.removeModel"),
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
            "cc-switch.form.qoderModelsHint",
            "The first model is used as the provider default unless the raw configuration selects another one."
          )}
        </p>
      </div>

      <RawJsonEditor
        value={config}
        onChange={onConfigChange}
        onValidityChange={props.onConfigValidityChange}
        hint={t(
          "cc-switch.form.qoderRawHint",
          "The whole provider node. Unknown fields are kept as written."
        )}
      />
    </div>
  );
}
