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

/// Model id input over an object key: the rename is committed on blur so the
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

  const addFetchedModel = (id: string) => {
    if (id in models) return;
    const next = modelsMap(config);
    next[id] = { name: id };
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
                {!native && (
                  <FetchModelsButton
                    app="opencode"
                    buildProvider={() => ({
                      id: "temp",
                      name: props.name || "temp",
                      settingsConfig: config,
                    })}
                    existing={Object.keys(models)}
                    onPick={addFetchedModel}
                  />
                )}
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
                  <div key={id} className="grid grid-cols-[1fr_1fr_auto] items-center gap-2">
                    <ModelKeyInput
                      value={id}
                      onRename={(value) => renameModel(id, value)}
                      placeholder={t("cc-switch.form.modelId", "Model ID")}
                    />
                    <Input
                      value={str(model.name)}
                      onChange={(event) => updateModelName(id, event.target.value)}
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
        </>
      )}

      <RawJsonEditor
        value={config}
        onChange={onConfigChange}
        hint={t(
          "cc-switch.form.openCodeRawHint",
          "The whole provider node. Unknown fields are kept as written."
        )}
      />
    </div>
  );
}
