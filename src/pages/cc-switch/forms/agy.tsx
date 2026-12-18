import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { FetchModelsButton, ModelFetchStatus } from "../fetch-models-button";
import { useModelFetch } from "../use-model-fetch";
import {
  ModelField,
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

const WIRE_PROTOCOLS = [
  { value: "genai", label: "Google Generative AI (genai)" },
  { value: "openai", label: "OpenAI-compatible (openai)" },
];

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/// Writes one environment variable, removing the key when the value is empty.
function withEnv(
  config: Record<string, unknown>,
  key: string,
  value: string
): Record<string, unknown> {
  const env = { ...record(config.env) };
  if (value) {
    env[key] = value;
  } else {
    delete env[key];
  }
  return { ...config, env };
}

/// Replaces the `gateway` block, dropping it when it becomes empty.
function withGateway(
  config: Record<string, unknown>,
  gateway: Record<string, unknown>
): Record<string, unknown> {
  const next = { ...config };
  if (Object.keys(gateway).length > 0) {
    next.gateway = gateway;
  } else {
    delete next.gateway;
  }
  return next;
}

/// Model IDs are a plain string array in `gateway.models`.
function gatewayModelIds(gateway: Record<string, unknown>): string[] {
  const raw = gateway.models;
  return Array.isArray(raw) ? raw.filter((id): id is string => typeof id === "string") : [];
}

interface HeaderRow {
  name: string;
  value: string;
}

function headerRows(gateway: Record<string, unknown>): HeaderRow[] {
  return Object.entries(record(gateway.customHeaders)).map(([name, value]) => ({
    name,
    value: str(value),
  }));
}

/// Antigravity provider form.
///
/// A stored provider is `{ env: { GEMINI_API_KEY, GOOGLE_GEMINI_BASE_URL,
/// GEMINI_MODEL }, gateway: {...} }`. The `gateway` block is Antigravity's own
/// Enterprise Gateway configuration; no local proxy or routing is set up here.
export function AgyForm(props: AppFormProps) {
  const { t } = useAppTranslation();
  const { config, onConfigChange } = props;
  const env = record(config.env);
  const gateway = record(config.gateway);
  const {
    models: fetchedModels,
    loading: modelsLoading,
    error: modelsError,
    empty: modelsEmpty,
    fetch: fetchModels,
  } = useModelFetch(
    "agy",
    () => ({
      id: "temp",
      name: props.name || "temp",
      settingsConfig: config,
    }),
    `${str(env.GOOGLE_GEMINI_BASE_URL)}|${str(env.GEMINI_API_KEY)}`
  );

  const setEnv = (key: string, value: string) => onConfigChange(withEnv(config, key, value));
  const commitGateway = (next: Record<string, unknown>) =>
    onConfigChange(withGateway(config, next));

  // Model IDs keep their own draft so an emptied row stays visible while it is
  // being retyped; only non-empty IDs are written to the config.
  const storedIds = gatewayModelIds(gateway);
  const storedIdsKey = JSON.stringify(storedIds);
  const [modelRows, setModelRows] = useState<string[]>(storedIds);
  const lastIdsKey = useRef(storedIdsKey);
  useEffect(() => {
    if (lastIdsKey.current === storedIdsKey) return;
    lastIdsKey.current = storedIdsKey;
    setModelRows(JSON.parse(storedIdsKey) as string[]);
  }, [storedIdsKey]);

  const commitModelIds = (rows: string[]) => {
    setModelRows(rows);
    const ids = rows.map((id) => id.trim()).filter(Boolean);
    lastIdsKey.current = JSON.stringify(ids);
    const next = { ...gateway };
    if (ids.length > 0) {
      // Keep the chosen default while a model ID is being retyped; the backend
      // falls back to the first model when it no longer names a listed one.
      next.models = ids;
    } else {
      delete next.models;
      delete next.defaultModel;
    }
    commitGateway(next);
  };

  // Custom headers follow the same draft pattern for the same reason.
  const storedHeaders = record(gateway.customHeaders);
  const storedHeadersKey = JSON.stringify(storedHeaders);
  const [headers, setHeaders] = useState<HeaderRow[]>(() => headerRows(gateway));
  const lastHeadersKey = useRef(storedHeadersKey);
  useEffect(() => {
    if (lastHeadersKey.current === storedHeadersKey) return;
    lastHeadersKey.current = storedHeadersKey;
    setHeaders(
      Object.entries(JSON.parse(storedHeadersKey) as Record<string, unknown>).map(
        ([name, value]) => ({ name, value: str(value) })
      )
    );
  }, [storedHeadersKey]);

  const commitHeaders = (rows: HeaderRow[]) => {
    setHeaders(rows);
    const nextHeaders: Record<string, string> = {};
    for (const row of rows) {
      const name = row.name.trim();
      if (name && row.value.trim()) nextHeaders[name] = row.value;
    }
    lastHeadersKey.current = JSON.stringify(nextHeaders);
    const next = { ...gateway };
    if (Object.keys(nextHeaders).length > 0) {
      next.customHeaders = nextHeaders;
    } else {
      delete next.customHeaders;
    }
    commitGateway(next);
  };

  const wire = str(gateway.wireProtocol) === "openai" ? "openai" : "genai";
  const setWire = (value: string) => {
    const next = { ...gateway };
    if (value === "openai") {
      next.wireProtocol = "openai";
    } else {
      delete next.wireProtocol;
    }
    commitGateway(next);
  };

  const defaultModel = str(gateway.defaultModel);
  const defaultOptions =
    defaultModel && !storedIds.includes(defaultModel)
      ? [
          ...storedIds.map((id) => ({ value: id, label: id })),
          { value: defaultModel, label: defaultModel },
        ]
      : storedIds.map((id) => ({ value: id, label: id }));

  const setDefaultModel = (value: string) => {
    const next = { ...gateway };
    if (value) {
      next.defaultModel = value;
    } else {
      delete next.defaultModel;
    }
    commitGateway(next);
  };

  const setCaCertPath = (value: string) => {
    const next = { ...gateway };
    if (value.trim()) {
      next.caCertPath = value;
    } else {
      delete next.caCertPath;
    }
    commitGateway(next);
  };

  const hasAdvanced =
    storedIds.length > 0 ||
    Object.keys(storedHeaders).length > 0 ||
    str(gateway.caCertPath).trim() !== "" ||
    wire === "openai";
  const [advancedOpen, setAdvancedOpen] = useState(hasAdvanced);
  useEffect(() => {
    if (hasAdvanced) setAdvancedOpen(true);
  }, [hasAdvanced]);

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
          "cc-switch.form.agyGatewayHint",
          "This is Antigravity's own configuration. The gateway block below is Antigravity's Enterprise Gateway, not a local proxy."
        )}
      </p>

      <TextField
        label={t("cc-switch.form.baseUrl")}
        value={str(env.GOOGLE_GEMINI_BASE_URL)}
        onChange={(value) => setEnv("GOOGLE_GEMINI_BASE_URL", value)}
        placeholder="https://generativelanguage.googleapis.com"
      />

      <SecretField
        value={str(env.GEMINI_API_KEY)}
        onChange={(value) => setEnv("GEMINI_API_KEY", value)}
        placeholder="•••••••"
      />

      <div className="space-y-1.5">
        <p className="text-sm font-medium">{t("cc-switch.form.defaultModel")}</p>
        <ModelField
          value={str(env.GEMINI_MODEL)}
          onChange={(value) => setEnv("GEMINI_MODEL", value)}
          placeholder="gemini-3.8-flash"
          label={t("cc-switch.form.defaultModel")}
          models={fetchedModels}
          loading={modelsLoading}
        />
        <p className="text-muted-foreground text-xs">
          {t(
            "cc-switch.form.agyModelHint",
            "The model Antigravity requests by default; leave blank for its built-in choice."
          )}
        </p>
      </div>

      <Collapsible
        open={advancedOpen}
        onOpenChange={setAdvancedOpen}
        className="border-border rounded-lg border p-4"
      >
        <CollapsibleTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-8 w-full justify-start gap-1.5 px-0 text-sm font-medium"
          >
            {advancedOpen ? (
              <ChevronDown className="size-4" />
            ) : (
              <ChevronRight className="size-4" />
            )}
            {t("cc-switch.form.advancedOptions", "Advanced gateway options")}
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent className="space-y-4 pt-2">
          <SelectField
            label={t("cc-switch.form.wireProtocol", "Wire protocol")}
            value={wire}
            onChange={setWire}
            options={WIRE_PROTOCOLS}
            hint={t(
              "cc-switch.form.agyWireHint",
              "The protocol Antigravity uses when it calls the gateway."
            )}
          />

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label>{t("cc-switch.form.models", "Models")}</Label>
              <div className="flex items-center gap-2">
                <FetchModelsButton loading={modelsLoading} onFetch={fetchModels} />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => commitModelIds([...modelRows, ""])}
                >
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
            {modelRows.length === 0 ? (
              <p className="text-muted-foreground text-xs">
                {t("cc-switch.form.modelsEmpty", "No models yet.")}
              </p>
            ) : (
              <div className="space-y-2">
                {modelRows.map((id, index) => (
                  <div
                    key={index}
                    className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2"
                  >
                    <ModelIdField
                      value={id}
                      onChange={(value) =>
                        commitModelIds(modelRows.map((other, i) => (i === index ? value : other)))
                      }
                      placeholder="gemini-3.8-flash"
                      label={t("cc-switch.form.rowField", {
                        field: t("cc-switch.form.modelId", "Model ID"),
                        index: index + 1,
                      })}
                      models={fetchedModels}
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      onClick={() => commitModelIds(modelRows.filter((_, i) => i !== index))}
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
                "cc-switch.form.agyModelsHint",
                "Model IDs the gateway exposes. The first one is the default unless set below."
              )}
            </p>
          </div>

          <SelectField
            label={t("cc-switch.form.defaultModel")}
            value={defaultModel}
            onChange={setDefaultModel}
            options={defaultOptions}
            placeholder={t("cc-switch.form.agyDefaultModelPlaceholder", "Choose a model")}
          />

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label>{t("cc-switch.form.customHeaders", "Custom headers")}</Label>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => commitHeaders([...headers, { name: "", value: "" }])}
              >
                <Plus className="size-4" />
                {t("cc-switch.form.addHeader", "Add header")}
              </Button>
            </div>
            {headers.length === 0 ? (
              <p className="text-muted-foreground text-xs">
                {t("cc-switch.form.headersEmpty", "No custom headers.")}
              </p>
            ) : (
              <div className="space-y-2">
                {headers.map((header, index) => (
                  <div
                    key={index}
                    className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 @md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]"
                  >
                    <Input
                      value={header.name}
                      onChange={(event) =>
                        commitHeaders(
                          headers.map((other, i) =>
                            i === index ? { ...other, name: event.target.value } : other
                          )
                        )
                      }
                      placeholder={t("cc-switch.form.headerName", "Header name")}
                      aria-label={t("cc-switch.form.rowField", {
                        field: t("cc-switch.form.headerName", "Header name"),
                        index: index + 1,
                      })}
                      autoComplete="off"
                    />
                    <Input
                      value={header.value}
                      onChange={(event) =>
                        commitHeaders(
                          headers.map((other, i) =>
                            i === index ? { ...other, value: event.target.value } : other
                          )
                        )
                      }
                      placeholder={t("cc-switch.form.headerValue", "Header value")}
                      aria-label={t("cc-switch.form.rowField", {
                        field: t("cc-switch.form.headerValue", "Header value"),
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
                      onClick={() => commitHeaders(headers.filter((_, i) => i !== index))}
                      aria-label={t("cc-switch.form.rowField", {
                        field: t("cc-switch.form.removeHeader", "Remove header"),
                        index: index + 1,
                      })}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <TextField
            label={t("cc-switch.form.caCertPath", "CA certificate path")}
            value={str(gateway.caCertPath)}
            onChange={setCaCertPath}
            placeholder="/path/to/ca.pem"
            hint={t(
              "cc-switch.form.agyCaCertHint",
              "Antigravity reads this certificate when it calls the gateway."
            )}
          />
        </CollapsibleContent>
      </Collapsible>

      <RawJsonEditor
        value={config}
        onChange={onConfigChange}
        onValidityChange={props.onConfigValidityChange}
        hint={t(
          "cc-switch.form.agyRawHint",
          "The whole Antigravity provider row (env, gateway and any other fields). Unknown fields are kept as written."
        )}
      />
    </div>
  );
}
