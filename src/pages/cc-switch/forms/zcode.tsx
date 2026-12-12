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

/// API protocols ZCode accepts for a provider.
const PROVIDER_KINDS = [
  { value: "anthropic", label: "Anthropic Messages" },
  { value: "openai-compatible", label: "OpenAI Chat Completions" },
  { value: "openai", label: "OpenAI Responses" },
];

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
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
/// row is not remounted on every keystroke.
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

/// ZCode provider form.
///
/// The native node is `kind` + `options.baseURL` / `options.apiKey` + a models
/// map. ZCode keeps every provider live at once; the switch only rewrites the
/// rules file.
export function ZCodeForm(props: AppFormProps) {
  const { t } = useAppTranslation();
  const { config, onConfigChange } = props;
  const options = record(config.options);
  const models = modelsMap(config);
  const kind = str(config.kind);

  // The provider name is written into the rule, so it follows the card name.
  const setName = (value: string) => {
    props.onNameChange(value);
    const next = { ...config };
    if (value) {
      next.name = value;
    } else {
      delete next.name;
    }
    onConfigChange(next);
  };

  const setKind = (value: string) => {
    const next = { ...config };
    if (value) {
      next.kind = value;
    } else {
      delete next.kind;
    }
    onConfigChange(next);
  };

  const setOption = (key: string, value: string) => onConfigChange(withOption(config, key, value));

  const renameModel = (from: string, to: string): boolean => {
    if (from === to || !to || to in models) return false;
    const next: ModelMap = {};
    for (const [id, value] of Object.entries(models)) {
      next[id === from ? to : id] = value;
    }
    onConfigChange(withModels(config, next));
    return true;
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

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-4">
        <NameField
          value={props.name}
          onChange={setName}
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
        label={t("cc-switch.form.apiProtocol")}
        value={kind}
        onChange={setKind}
        options={PROVIDER_KINDS}
        placeholder={t("cc-switch.form.apiProtocolPlaceholder")}
        hint={t(
          "cc-switch.form.zcodeKindHint",
          "The API protocol ZCode uses when talking to this endpoint."
        )}
      />

      <TextField
        label={t("cc-switch.form.baseUrl")}
        value={str(options.baseURL)}
        onChange={(value) => setOption("baseURL", value)}
        placeholder="https://api.example.com/v1"
        hint={t(
          "cc-switch.form.zcodeUrlHint",
          "Base URL written to the provider rule. ZCode keeps all providers live at once."
        )}
      />

      <SecretField
        value={str(options.apiKey)}
        onChange={(value) => setOption("apiKey", value)}
        placeholder="•••••••"
      />

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <Label>{t("cc-switch.form.models")}</Label>
          <div className="flex items-center gap-2">
            <FetchModelsButton
              app="zcode"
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
              {t("cc-switch.form.addModel")}
            </Button>
          </div>
        </div>
        {Object.keys(models).length === 0 ? (
          <p className="text-muted-foreground text-xs">{t("cc-switch.form.modelsEmpty")}</p>
        ) : (
          <div className="space-y-2">
            {Object.entries(models).map(([id, model]) => (
              <div key={id} className="grid grid-cols-[1fr_1fr_auto] items-center gap-2">
                <ModelKeyInput
                  value={id}
                  onRename={(value) => renameModel(id, value)}
                  placeholder={t("cc-switch.form.modelId")}
                />
                <Input
                  value={str(model.name)}
                  onChange={(event) => {
                    const next = modelsMap(config);
                    const row = { ...next[id] };
                    if (event.target.value) {
                      row.name = event.target.value;
                    } else {
                      delete row.name;
                    }
                    next[id] = row;
                    onConfigChange(withModels(config, next));
                  }}
                  placeholder={t("cc-switch.form.modelName")}
                  autoComplete="off"
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={() => removeModel(id)}
                  aria-label={t("cc-switch.form.removeModel")}
                >
                  <Trash2 className="size-4" />
                </Button>
              </div>
            ))}
          </div>
        )}
        <p className="text-muted-foreground text-xs">{t("cc-switch.form.modelsHint")}</p>
      </div>

      <RawJsonEditor
        value={config}
        onChange={onConfigChange}
        hint={t(
          "cc-switch.form.zcodeRawHint",
          "The whole provider rule. Unknown fields and token limits are kept as written."
        )}
      />
    </div>
  );
}
