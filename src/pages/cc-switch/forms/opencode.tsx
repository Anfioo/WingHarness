import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { FetchModelsButton, ModelFetchStatus } from "../fetch-models-button";
import { useModelFetch } from "../use-model-fetch";
import {
  ModelKeyField,
  NameField,
  NotesField,
  RawJsonEditor,
  SecretField,
  SelectField,
  TextField,
  WebsiteField,
} from "./kit";
import type { AppFormProps } from "./types";

/// npm packages OpenCode presets use; a custom package already stored stays in
/// the list so selecting it again never drops it.
const NPM_PACKAGES = [
  { value: "@ai-sdk/openai", label: "OpenAI Responses" },
  { value: "@ai-sdk/openai-compatible", label: "OpenAI Compatible" },
  { value: "@ai-sdk/anthropic", label: "Anthropic" },
  { value: "@ai-sdk/amazon-bedrock", label: "Amazon Bedrock" },
  { value: "@ai-sdk/google", label: "Google (Gemini)" },
];

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/// V1 nodes are the SDK shape (`npm` + `options` + `models`); anything that
/// declares native fields instead is a V2 node and belongs in the raw editor.
function isNativeNode(config: Record<string, unknown>): boolean {
  const hasAny = (keys: string[]) => keys.some((key) => config[key] !== undefined);
  return (
    !hasAny(["npm", "options", "api"]) &&
    hasAny(["package", "settings", "headers", "body", "canonical"])
  );
}

/// Writes one SDK option, removing the key when the value is empty.
function withOption(
  config: Record<string, unknown>,
  key: string,
  value: string
): Record<string, unknown> {
  const options = { ...record(config.options) };
  if (value) {
    options[key] = value;
  } else {
    delete options[key];
  }
  const next = { ...config };
  if (Object.keys(options).length > 0) {
    next.options = options;
  } else {
    delete next.options;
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

/// OpenCode provider form.
///
/// V1 fields map onto `options.baseURL` / `options.apiKey`; V2 native nodes are
/// edited through the raw JSON editor, which stays available for both.
export function OpenCodeForm(props: AppFormProps) {
  const { t } = useAppTranslation();
  const { config, onConfigChange } = props;
  const native = isNativeNode(config);
  const options = record(config.options);
  const npm = str(config.npm);
  const models = modelsMap(config);
  const {
    models: fetchedModels,
    loading: modelsLoading,
    error: modelsError,
    empty: modelsEmpty,
    fetch: fetchModels,
  } = useModelFetch(
    "opencode",
    () => ({
      id: "temp",
      name: props.name || "temp",
      settingsConfig: config,
    }),
    `${str(options.baseURL)}|${str(options.apiKey)}|${npm}`
  );

  const setOption = (key: string, value: string) => onConfigChange(withOption(config, key, value));

  const setNpm = (value: string) => {
    const next = { ...config };
    if (value) {
      next.npm = value;
    } else {
      delete next.npm;
    }
    onConfigChange(next);
  };

  const renameModel = (from: string, to: string): boolean => {
    if (from === to || !to || to in models) return false;
    const next: ModelMap = {};
    for (const [id, value] of Object.entries(models)) {
      next[id === from ? to : id] = value;
    }
    onConfigChange(withModels(config, next));
    return true;
  };

  const updateModelName = (id: string, name: string) => {
    const next = modelsMap(config);
    const row = { ...next[id] };
    if (name) {
      row.name = name;
    } else {
      delete row.name;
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

  const removeModel = (id: string) => {
    const next = modelsMap(config);
    delete next[id];
    onConfigChange(withModels(config, next));
  };

  const npmOptions =
    npm && !NPM_PACKAGES.some((option) => option.value === npm)
      ? [...NPM_PACKAGES, { value: npm, label: npm }]
      : NPM_PACKAGES;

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

      {native ? (
        <p className="text-muted-foreground text-xs">
          {t(
            "cc-switch.form.openCodeNativeHint",
            "This provider is a native V2 node. Edit it in the raw configuration below."
          )}
        </p>
      ) : (
        <>
          <p className="text-muted-foreground text-xs">
            {t(
              "cc-switch.form.openCodeV1Hint",
              "These fields are written to options.baseURL and options.apiKey. For a V2 native node, use the raw configuration."
            )}
          </p>

          <SelectField
            label={t("cc-switch.form.npmPackage", "npm package")}
            value={npm}
            onChange={setNpm}
            options={npmOptions}
            placeholder={t("cc-switch.form.npmPackagePlaceholder", "Choose a package")}
            hint={t(
              "cc-switch.form.npmPackageHint",
              "The AI SDK package OpenCode loads for this provider."
            )}
          />

          <TextField
            label={t("cc-switch.form.baseUrl")}
            value={str(options.baseURL)}
            onChange={(value) => setOption("baseURL", value)}
            placeholder="https://..."
          />

          <SecretField
            value={str(options.apiKey)}
            onChange={(value) => setOption("apiKey", value)}
            placeholder="•••••••"
          />

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label>{t("cc-switch.form.models", "Models")}</Label>
              <div className="flex items-center gap-2">
                {!native && <FetchModelsButton loading={modelsLoading} onFetch={fetchModels} />}
                <Button type="button" variant="outline" size="sm" onClick={addModel}>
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
            {Object.keys(models).length === 0 ? (
              <p className="text-muted-foreground text-xs">
                {t("cc-switch.form.modelsEmpty", "No models yet.")}
              </p>
            ) : (
              <div className="space-y-2">
                {Object.entries(models).map(([id, model], index) => (
                  <div
                    key={id}
                    className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 @md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]"
                  >
                    <ModelKeyField
                      value={id}
                      onRename={(value) => renameModel(id, value)}
                      placeholder={t("cc-switch.form.modelId", "Model ID")}
                      label={t("cc-switch.form.rowField", {
                        field: t("cc-switch.form.modelId", "Model ID"),
                        index: index + 1,
                      })}
                      models={fetchedModels}
                    />
                    <Input
                      value={str(model.name)}
                      onChange={(event) => updateModelName(id, event.target.value)}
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
                      onClick={() => removeModel(id)}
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
        </>
      )}

      <RawJsonEditor
        value={config}
        onChange={onConfigChange}
        onValidityChange={props.onConfigValidityChange}
        hint={t(
          "cc-switch.form.openCodeRawHint",
          "The whole provider node. Unknown fields are kept as written."
        )}
      />
    </div>
  );
}
