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

/// Model rows are objects; per-model overrides and unknown fields survive an edit.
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

/// WorkBuddy provider form.
///
/// The top-level `vendor` / `url` / `apiKey` are copied into every model entry
/// that has no override of its own; a model may still carry its own endpoint
/// and key.
export function WorkBuddyForm(props: AppFormProps) {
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
    "workbuddy",
    () => ({
      id: "temp",
      name: props.name || "temp",
      settingsConfig: config,
    }),
    `${str(config.url)}|${str(config.apiKey)}|${str(config.vendor)}`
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

      <TextField
        label={t("cc-switch.form.baseUrl")}
        value={str(config.url)}
        onChange={(value) => setField("url", value)}
        placeholder="https://api.example.com/v1/chat/completions"
        hint={t(
          "cc-switch.form.workbuddyUrlHint",
          "Full Chat Completions endpoint. It is copied into every model entry that has no endpoint override."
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
          "cc-switch.form.workbuddyVendorHint",
          "Vendor label WorkBuddy shows next to the model ID."
        )}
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
              <div key={index} className="border-border space-y-2 rounded-md border p-2">
                <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 @md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
                  <ModelIdField
                    value={str(row.id)}
                    onChange={(value) => updateRow(index, "id", value)}
                    placeholder={t("cc-switch.form.modelId")}
                    label={t("cc-switch.form.rowField", {
                      field: t("cc-switch.form.modelId"),
                      index: index + 1,
                    })}
                    models={fetchedModels}
                  />
                  <Input
                    value={str(row.name)}
                    onChange={(event) => updateRow(index, "name", event.target.value)}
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
                <div className="grid grid-cols-1 gap-2 @sm:grid-cols-2">
                  <Input
                    value={str(row.url)}
                    onChange={(event) => updateRow(index, "url", event.target.value)}
                    placeholder={t(
                      "cc-switch.form.modelUrlOverride",
                      "Endpoint override (optional)"
                    )}
                    aria-label={t("cc-switch.form.rowField", {
                      field: t("cc-switch.form.modelUrlOverride", "Endpoint override (optional)"),
                      index: index + 1,
                    })}
                    autoComplete="off"
                  />
                  <Input
                    type="password"
                    value={str(row.apiKey)}
                    onChange={(event) => updateRow(index, "apiKey", event.target.value)}
                    placeholder={t(
                      "cc-switch.form.modelApiKeyOverride",
                      "API key override (optional)"
                    )}
                    aria-label={t("cc-switch.form.rowField", {
                      field: t("cc-switch.form.modelApiKeyOverride", "API key override (optional)"),
                      index: index + 1,
                    })}
                    autoComplete="off"
                  />
                </div>
              </div>
            ))}
          </div>
        )}
        <p className="text-muted-foreground text-xs">{t("cc-switch.form.modelsHint")}</p>
      </div>

      <RawJsonEditor
        value={config}
        onChange={onConfigChange}
        onValidityChange={props.onConfigValidityChange}
        hint={t(
          "cc-switch.form.workbuddyRawHint",
          "The whole provider node. Unknown fields are kept as written."
        )}
      />
    </div>
  );
}
