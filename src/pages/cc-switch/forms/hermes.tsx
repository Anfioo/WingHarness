import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { FetchModelsButton } from "../fetch-models-button";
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

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/// Writes one snake_case field, removing the key when the value is empty.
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

/// Hermes provider form.
///
/// Hermes keeps providers flat and in snake_case inside
/// `~/.hermes/config.yaml`; the editor works on that node as JSON.
export function HermesForm(props: AppFormProps) {
  const { t } = useAppTranslation();
  const { config, onConfigChange } = props;
  const rows = modelRows(config);
  const {
    models: fetchedModels,
    loading: modelsLoading,
    fetch: fetchModels,
  } = useModelFetch("hermes", () => ({
    id: "temp",
    name: props.name || "temp",
    settingsConfig: config,
  }));

  const setField = (key: string, value: string) => onConfigChange(withField(config, key, value));

  const addFetchedModel = (id: string) => {
    if (rows.some((row) => str(row.id) === id)) return;
    onConfigChange(withRows(config, [...modelRows(config), { id, name: id }]));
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

      <TextField
        label={t("cc-switch.form.baseUrl")}
        value={str(config.base_url)}
        onChange={(value) => setField("base_url", value)}
        placeholder="https://..."
      />

      <SecretField
        value={str(config.api_key)}
        onChange={(value) => setField("api_key", value)}
        placeholder="•••••••"
      />

      <div className="space-y-1.5">
        <p className="text-sm font-medium">{t("cc-switch.form.defaultModel")}</p>
        <ModelField
          value={str(config.model)}
          onChange={(value) => setField("model", value)}
          placeholder={t("cc-switch.form.modelId", "Model ID")}
          models={fetchedModels}
          loading={modelsLoading}
          onFetch={fetchModels}
        />
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <Label>{t("cc-switch.form.models", "Models")}</Label>
          <div className="flex items-center gap-2">
            <FetchModelsButton
              app="hermes"
              buildProvider={() => ({
                id: "temp",
                name: props.name || "temp",
                settingsConfig: config,
              })}
              existing={rows.map((row) => str(row.id))}
              onPick={addFetchedModel}
            />
            <Button type="button" variant="outline" size="sm" onClick={addRow}>
              <Plus className="size-4" />
              {t("cc-switch.form.addModel", "Add model")}
            </Button>
          </div>
        </div>
        {rows.length === 0 ? (
          <p className="text-muted-foreground text-xs">
            {t("cc-switch.form.modelsEmpty", "No models yet.")}
          </p>
        ) : (
          <div className="space-y-2">
            {rows.map((model, index) => (
              <div key={index} className="grid grid-cols-[1fr_1fr_auto] items-center gap-2">
                <Input
                  value={str(model.id)}
                  onChange={(event) => updateRow(index, "id", event.target.value)}
                  placeholder={t("cc-switch.form.modelId", "Model ID")}
                  autoComplete="off"
                />
                <Input
                  value={str(model.name)}
                  onChange={(event) => updateRow(index, "name", event.target.value)}
                  placeholder={t("cc-switch.form.modelName", "Display name")}
                  autoComplete="off"
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={() => removeRow(index)}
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
          "cc-switch.form.hermesRawHint",
          "The provider node written to config.yaml. Unknown fields are kept as written."
        )}
      />
    </div>
  );
}
