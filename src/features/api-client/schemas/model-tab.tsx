import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Braces, Code2, FileCode2, FileJson2, Plus, Save, Trash2, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { EmptyPane } from "@/components/api-client/empty-pane";
import { CodeletView, type CodeletLanguage } from "@/components/codelet-view";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/overlays";
import { ConfirmDeleteDialog } from "@/features/api-client/collection/dialogs";
import { CopyButton } from "@/features/api-client/response/copy-button";
import { useApiClient } from "@/features/api-client/store";
import {
  MODEL_CODE_LANGUAGES,
  generateModelCode,
  type ModelCodeLanguage,
} from "@/lib/api-core/schema-codegen";
import { indexModels, resolveRef, schemaExample, schemaFields } from "@/lib/api-core/schema-view";
import type { ApiSchema } from "@/lib/api-core/types";

type JsonObject = Record<string, unknown>;

/** Simple JSON Schema types a field may be edited to directly. */
const BASE_TYPES = new Set(["string", "integer", "number", "boolean", "array", "object", "null"]);

/** Codelet grammar for each generated-code language. */
const CODE_VIEW_LANGUAGE: Record<ModelCodeLanguage, CodeletLanguage> = {
  typescript: "javascript",
  go: "go",
  java: "java",
  python: "python",
};

/** Display names of the code generation targets; proper nouns stay untranslated. */
const CODE_LANGUAGE_LABELS: Record<ModelCodeLanguage, string> = {
  typescript: "TypeScript",
  go: "Go",
  java: "Java",
  python: "Python",
};

/** Editable row of the field table, remembering the values it loaded with. */
interface FieldDraft {
  id: string;
  name: string;
  type: string;
  format: string;
  required: boolean;
  description: string;
  example: string;
  initialType: string;
  initialFormat: string;
  initialDescription: string;
  initialExample: string;
  /** Raw property schema the row was loaded from; `null` for a new field. */
  original: JsonObject | null;
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Readable text for a field example: strings as-is, everything else as JSON. */
function exampleToText(value: unknown): string {
  if (value === undefined) return "";
  if (typeof value === "string") return value;
  return JSON.stringify(value);
}

/** Parse an edited example back to a JSON value, falling back to plain text. */
function parseExampleText(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** Collect a model's raw property schemas, following `$ref` and `allOf`. */
function collectRawProperties(
  schema: JsonObject,
  index: Map<string, ApiSchema>,
  seen: Set<string>
): JsonObject {
  if (typeof schema.$ref === "string") {
    if (seen.has(schema.$ref)) return {};
    const target = resolveRef(schema.$ref, index);
    if (!target) return {};
    const next = new Set(seen);
    next.add(schema.$ref);
    return collectRawProperties(target, index, next);
  }
  const properties: JsonObject = {};
  if (Array.isArray(schema.allOf)) {
    for (const part of schema.allOf) {
      if (isObject(part)) Object.assign(properties, collectRawProperties(part, index, seen));
    }
  }
  if (isObject(schema.properties)) Object.assign(properties, schema.properties);
  return properties;
}

/** Build a property schema for an edited type label such as `string` or `Pet[]`. */
function propertyForTypeLabel(label: string, models: ApiSchema[]): JsonObject {
  const trimmed = label.trim();
  if (trimmed === "") return {};
  if (trimmed.endsWith("[]")) {
    return { type: "array", items: propertyForTypeLabel(trimmed.slice(0, -2), models) };
  }
  if (BASE_TYPES.has(trimmed)) {
    return trimmed === "array" ? { type: "array", items: {} } : { type: trimmed };
  }
  if (trimmed === "oneOf" || trimmed === "anyOf") return {};
  if (models.some((model) => model.name === trimmed)) {
    return { $ref: `#/components/schemas/${trimmed}` };
  }
  return { type: trimmed };
}

/** Replace a property's type keywords when the user edits its type label. */
function applyTypeLabel(raw: JsonObject, label: string, models: ApiSchema[]): JsonObject {
  const next: JsonObject = { ...raw };
  delete next.$ref;
  delete next.oneOf;
  delete next.anyOf;
  delete next.allOf;
  delete next.type;
  delete next.items;
  delete next.properties;
  return { ...next, ...propertyForTypeLabel(label, models) };
}

/** Initial field rows for one model, preserving untouched raw properties. */
function buildDrafts(schema: ApiSchema, models: ApiSchema[]): FieldDraft[] {
  const rawProperties = collectRawProperties(schema.schema, indexModels(models), new Set());
  return schemaFields(schema, models).map((field) => {
    const raw = rawProperties[field.name];
    const example = exampleToText(field.example);
    return {
      id: crypto.randomUUID(),
      name: field.name,
      type: field.type,
      format: field.format,
      required: field.required,
      description: field.description,
      example,
      initialType: field.type,
      initialFormat: field.format,
      initialDescription: field.description,
      initialExample: example,
      original: isObject(raw) ? raw : null,
    };
  });
}

/** Rebuild the model's JSON Schema object from the edited rows. */
function nextModelSchema(
  base: JsonObject,
  fields: FieldDraft[],
  description: string,
  initialDescription: string,
  models: ApiSchema[]
): JsonObject {
  const properties: JsonObject = {};
  const required: string[] = [];
  for (const field of fields) {
    const key = field.name.trim();
    if (key === "") continue;
    let raw: JsonObject = field.original
      ? { ...field.original }
      : propertyForTypeLabel(field.initialType, models);
    if (field.type !== field.initialType) {
      raw = applyTypeLabel(raw, field.type, models);
    }
    if (field.format !== field.initialFormat) {
      const format = field.format.trim();
      if (format === "") delete raw.format;
      else raw.format = format;
    }
    if (field.description !== field.initialDescription) {
      if (field.description === "") delete raw.description;
      else raw.description = field.description;
    }
    if (field.example !== field.initialExample) {
      if (field.example.trim() === "") delete raw.example;
      else raw.example = parseExampleText(field.example);
    }
    properties[key] = raw;
    if (field.required) required.push(key);
  }

  const next: JsonObject = { ...base };
  delete next.$ref;
  delete next.allOf;
  if (typeof next.type !== "string" && !Array.isArray(next.type)) next.type = "object";
  next.properties = properties;
  if (required.length > 0) next.required = required;
  else delete next.required;
  if (description !== initialDescription) {
    if (description.trim() === "") delete next.description;
    else next.description = description.trim();
  }
  return next;
}

/** Infer a minimal JSON Schema from a parsed JSON value. */
function inferSchema(value: unknown): JsonObject {
  if (value === null) return { type: "null" };
  if (Array.isArray(value)) {
    return {
      type: "array",
      items: value.length > 0 ? inferSchema(value[0]) : {},
    };
  }
  if (isObject(value)) {
    const properties: JsonObject = {};
    for (const [key, entry] of Object.entries(value)) {
      properties[key] = { ...inferSchema(entry), example: entry };
    }
    const schema: JsonObject = { type: "object", properties };
    const keys = Object.keys(value);
    if (keys.length > 0) schema.required = keys;
    return schema;
  }
  if (typeof value === "string") return { type: "string" };
  if (typeof value === "number") return { type: Number.isInteger(value) ? "integer" : "number" };
  if (typeof value === "boolean") return { type: "boolean" };
  return {};
}

/** A unique upper-camel model name derived from a request name. */
function uniqueModelName(base: string, models: ApiSchema[]): string {
  const words = base
    .replace(/[^A-Za-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((word) => word !== "");
  const joined = words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join("");
  const candidate = joined !== "" && /^[A-Za-z_]/.test(joined) ? joined : "Model";
  const taken = new Set(models.map((model) => model.name));
  if (!taken.has(candidate)) return candidate;
  let suffix = 2;
  while (taken.has(`${candidate}${suffix}`)) suffix += 1;
  return `${candidate}${suffix}`;
}

export interface ModelTabProps {
  /** Name of the model shown in this tab. */
  name: string;
}

/**
 * The main-area detail tab for one data model: edit the field table, generate
 * a model from JSON or the current response, preview the example JSON and
 * generate model code in TypeScript, Go, Java or Python.
 */
export function ModelTab({ name }: ModelTabProps): ReactNode {
  const { t } = useTranslation("translation", { keyPrefix: "apiClient.schemas" });
  const { t: tCommon } = useTranslation("translation", { keyPrefix: "apiClient.common" });
  const tree = useApiClient((state) => state.tree);
  const saveSchema = useApiClient((state) => state.saveSchema);
  const removeSchema = useApiClient((state) => state.removeSchema);
  const selectSchemaTab = useApiClient((state) => state.selectSchemaTab);
  const response = useApiClient((state) => state.sendState.response);
  const draftRequest = useApiClient((state) => state.draft);

  const models = useMemo(() => tree?.schemas ?? [], [tree]);
  const model = models.find((item) => item.name === name) ?? null;

  const [fields, setFields] = useState<FieldDraft[]>([]);
  const [description, setDescription] = useState("");
  const [initialDescription, setInitialDescription] = useState("");
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [fromJsonOpen, setFromJsonOpen] = useState(false);
  const [jsonName, setJsonName] = useState("");
  const [jsonText, setJsonText] = useState("");
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [codeOpen, setCodeOpen] = useState(false);
  const [codeLanguage, setCodeLanguage] = useState<ModelCodeLanguage>("typescript");

  // Reset the editable rows whenever the tab switches to a model or the saved
  // model instance is replaced by a new one.
  useEffect(() => {
    if (!model) {
      setFields([]);
      setDescription("");
      setInitialDescription("");
      return;
    }
    const currentModels = useApiClient.getState().tree?.schemas ?? [];
    const nextDescription =
      typeof model.schema.description === "string" ? model.schema.description : "";
    setFields(buildDrafts(model, currentModels));
    setDescription(nextDescription);
    setInitialDescription(nextDescription);
  }, [model]);

  const previewSchema = useMemo(() => {
    if (!model) return {};
    return nextModelSchema(model.schema, fields, description, initialDescription, models);
  }, [model, fields, description, initialDescription, models]);

  const exampleJson = useMemo(() => {
    if (!model) return "";
    return schemaExample({ name: model.name, schema: previewSchema }, models);
  }, [model, previewSchema, models]);

  const generatedCode = useMemo(() => {
    if (!model) return "";
    try {
      return generateModelCode([{ name: model.name, schema: previewSchema }], codeLanguage);
    } catch (error) {
      console.error("Failed to generate the model code:", error);
      return "";
    }
  }, [model, previewSchema, codeLanguage]);

  const updateField = (id: string, patch: Partial<FieldDraft>) => {
    setFields((current) =>
      current.map((field) => (field.id === id ? { ...field, ...patch } : field))
    );
  };

  const addField = () => {
    setFields((current) => {
      const taken = new Set(current.map((field) => field.name));
      let index = current.length + 1;
      while (taken.has(`field${index}`)) index += 1;
      const fieldName = `field${index}`;
      return [
        ...current,
        {
          id: crypto.randomUUID(),
          name: fieldName,
          type: "string",
          format: "",
          required: false,
          description: "",
          example: "",
          initialType: "string",
          initialFormat: "",
          initialDescription: "",
          initialExample: "",
          original: null,
        },
      ];
    });
  };

  const removeField = (id: string) => {
    setFields((current) => current.filter((field) => field.id !== id));
  };

  const handleSave = () => {
    if (!model) return;
    saveSchema({ name: model.name, schema: previewSchema });
    toast.success(t("saveSuccess", { name: model.name }));
  };

  const handleDelete = () => {
    if (!model) return;
    removeSchema(model.name);
    toast.success(t("deleteSuccess", { name: model.name }));
    setDeleteOpen(false);
  };

  const openFromJson = (initialName = "", initialJson = "") => {
    setJsonName(initialName);
    setJsonText(initialJson);
    setJsonError(null);
    setFromJsonOpen(true);
  };

  const extractFromResponse = () => {
    const body = response?.bodyText ?? "";
    if (body.trim() === "") {
      toast.error(t("extractEmpty"));
      return;
    }
    try {
      JSON.parse(body);
    } catch {
      toast.error(t("invalidJson"));
      return;
    }
    const baseName = draftRequest?.name?.trim() || "Response";
    openFromJson(uniqueModelName(baseName, models), body);
  };

  const submitFromJson = () => {
    const trimmedName = jsonName.trim();
    if (trimmedName === "") {
      setJsonError(t("schemaRequired"));
      return;
    }
    if (models.some((item) => item.name === trimmedName)) {
      setJsonError(t("duplicateName"));
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonText);
    } catch {
      setJsonError(t("invalidJson"));
      return;
    }
    saveSchema({ name: trimmedName, schema: inferSchema(parsed) });
    selectSchemaTab(trimmedName);
    toast.success(t("saveSuccess", { name: trimmedName }));
    setFromJsonOpen(false);
  };

  if (!tree || !model) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <EmptyPane
          icon={<Braces className="size-5" />}
          title={t("noSchema")}
          description=""
          className="flex-1"
        />
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="border-border flex h-9 shrink-0 items-center gap-1.5 border-b px-3">
        <Braces className="text-muted-foreground size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate font-mono text-xs font-medium" title={model.name}>
          {model.name}
        </span>
        <Button size="xs" onClick={handleSave}>
          <Save className="size-3.5" />
          {t("save")}
        </Button>
        <Button variant="destructive" size="xs" onClick={() => setDeleteOpen(true)}>
          <Trash2 className="size-3.5" />
          {t("delete")}
        </Button>
      </div>

      <div className="border-border flex h-9 shrink-0 items-center gap-1.5 border-b px-3">
        <Button variant="outline" size="xs" onClick={() => openFromJson()}>
          <FileJson2 className="size-3.5" />
          {t("generateFromJson")}
        </Button>
        <Button variant="outline" size="xs" onClick={extractFromResponse}>
          <FileCode2 className="size-3.5" />
          {t("extractFromResponse")}
        </Button>
        <Button variant="outline" size="xs" onClick={() => setCodeOpen(true)}>
          <Code2 className="size-3.5" />
          {t("generateCode")}
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-auto p-3">
        <div className="space-y-3">
          <div className="space-y-1">
            <Label htmlFor="api-model-description" className="text-xs">
              {t("description")}
            </Label>
            <Input
              id="api-model-description"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              className="h-8 text-xs"
            />
          </div>

          <div>
            <div className="mb-1.5 flex items-center gap-1.5">
              <span className="text-muted-foreground text-[11px] font-semibold tracking-wide uppercase">
                {t("fields")}
              </span>
              <span className="text-muted-foreground text-[11px] tabular-nums">
                {fields.length}
              </span>
              <Button
                variant="ghost"
                size="xs"
                className="ml-auto gap-1 text-xs"
                onClick={addField}
              >
                <Plus className="size-3.5" />
                {t("addField")}
              </Button>
            </div>

            {fields.length === 0 ? (
              <p className="text-muted-foreground px-1 py-2 text-xs">{t("emptyFields")}</p>
            ) : (
              <div className="border-border overflow-x-auto rounded-md border">
                <table className="w-full min-w-[640px] border-collapse text-xs">
                  <thead className="bg-muted/40 text-muted-foreground">
                    <tr>
                      <th className="px-2 py-1.5 text-left text-[11px] font-medium">
                        {t("fieldName")}
                      </th>
                      <th className="px-2 py-1.5 text-left text-[11px] font-medium">{t("type")}</th>
                      <th className="px-2 py-1.5 text-left text-[11px] font-medium">
                        {t("format")}
                      </th>
                      <th className="px-2 py-1.5 text-center text-[11px] font-medium">
                        {t("required")}
                      </th>
                      <th className="px-2 py-1.5 text-left text-[11px] font-medium">
                        {t("description")}
                      </th>
                      <th className="px-2 py-1.5 text-left text-[11px] font-medium">
                        {t("example")}
                      </th>
                      <th className="w-8 px-1 py-1.5" />
                    </tr>
                  </thead>
                  <tbody>
                    {fields.map((field) => (
                      <tr key={field.id} className="border-border border-t">
                        <td className="w-32 p-1">
                          <Input
                            value={field.name}
                            spellCheck={false}
                            aria-label={t("fieldName")}
                            className="h-7 font-mono text-xs"
                            onChange={(event) =>
                              updateField(field.id, { name: event.target.value })
                            }
                          />
                        </td>
                        <td className="w-28 p-1">
                          <Input
                            value={field.type}
                            spellCheck={false}
                            list="api-model-type-options"
                            aria-label={t("type")}
                            className="h-7 font-mono text-xs"
                            onChange={(event) =>
                              updateField(field.id, { type: event.target.value })
                            }
                          />
                        </td>
                        <td className="w-24 p-1">
                          <Input
                            value={field.format}
                            spellCheck={false}
                            aria-label={t("format")}
                            className="h-7 font-mono text-xs"
                            onChange={(event) =>
                              updateField(field.id, { format: event.target.value })
                            }
                          />
                        </td>
                        <td className="p-1 text-center">
                          <Checkbox
                            checked={field.required}
                            aria-label={`${t("required")} ${field.name}`}
                            onCheckedChange={(checked) =>
                              updateField(field.id, { required: checked === true })
                            }
                          />
                        </td>
                        <td className="min-w-36 p-1">
                          <Input
                            value={field.description}
                            aria-label={t("description")}
                            className="h-7 text-xs"
                            onChange={(event) =>
                              updateField(field.id, { description: event.target.value })
                            }
                          />
                        </td>
                        <td className="min-w-32 p-1">
                          <Input
                            value={field.example}
                            spellCheck={false}
                            aria-label={t("example")}
                            className="h-7 font-mono text-xs"
                            onChange={(event) =>
                              updateField(field.id, { example: event.target.value })
                            }
                          />
                        </td>
                        <td className="p-1">
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            aria-label={t("removeField", { name: field.name })}
                            title={t("removeField", { name: field.name })}
                            onClick={() => removeField(field.id)}
                          >
                            <X className="size-3.5" />
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <datalist id="api-model-type-options">
              {Array.from(BASE_TYPES).map((type) => (
                <option key={type} value={type} />
              ))}
              {models.map((item) => (
                <option key={item.name} value={item.name} />
              ))}
            </datalist>
          </div>

          <div>
            <div className="mb-1 flex items-center gap-1.5">
              <span className="text-muted-foreground text-[11px] font-semibold tracking-wide uppercase">
                {t("example")}
              </span>
              <CopyButton
                text={exampleJson}
                label={tCommon("actions.copy")}
                className="text-muted-foreground ml-auto"
              />
            </div>
            <div className="border-border h-48 overflow-hidden rounded-md border">
              <CodeletView value={exampleJson} language="json" ariaLabel={t("model")} />
            </div>
          </div>
        </div>
      </div>

      <Dialog open={fromJsonOpen} onOpenChange={(next) => !next && setFromJsonOpen(false)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{t("fromJsonTitle")}</DialogTitle>
            <DialogDescription>{t("fromJsonDescription")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <div className="space-y-1">
              <Label htmlFor="api-model-from-json-name" className="text-xs">
                {t("name")}
              </Label>
              <Input
                id="api-model-from-json-name"
                value={jsonName}
                placeholder={t("namePlaceholder")}
                onChange={(event) => {
                  setJsonName(event.target.value);
                  setJsonError(null);
                }}
                autoFocus
              />
            </div>
            <Textarea
              value={jsonText}
              spellCheck={false}
              placeholder={t("jsonPlaceholder")}
              aria-label={t("fromJsonTitle")}
              className="max-h-[40vh] min-h-48 resize-y font-mono text-xs"
              onChange={(event) => {
                setJsonText(event.target.value);
                setJsonError(null);
              }}
            />
            {jsonError ? (
              <p className="text-destructive text-xs" role="alert">
                {jsonError}
              </p>
            ) : null}
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setFromJsonOpen(false)}>
              {tCommon("actions.cancel")}
            </Button>
            <Button
              onClick={submitFromJson}
              disabled={jsonName.trim() === "" || jsonText.trim() === ""}
            >
              {t("save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={codeOpen} onOpenChange={setCodeOpen}>
        <DialogContent className="max-h-[85vh] max-w-2xl grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden">
          <DialogHeader>
            <DialogTitle>{t("codeTitle")}</DialogTitle>
            <DialogDescription>{t("generateCode")}</DialogDescription>
          </DialogHeader>
          <div className="flex min-h-0 flex-col gap-2">
            <div className="flex shrink-0 items-center gap-2">
              <Label htmlFor="api-model-code-language" className="text-xs">
                {t("codeLanguage")}
              </Label>
              <Select
                value={codeLanguage}
                onValueChange={(value) => setCodeLanguage(value as ModelCodeLanguage)}
              >
                <SelectTrigger id="api-model-code-language" size="sm" className="w-40">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {MODEL_CODE_LANGUAGES.map((language) => (
                    <SelectItem key={language} value={language}>
                      {CODE_LANGUAGE_LABELS[language]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <CopyButton
                text={generatedCode}
                label={tCommon("actions.copy")}
                className="text-muted-foreground ml-auto"
              />
            </div>
            <div className="border-border min-h-0 flex-1 overflow-hidden rounded-md border">
              <CodeletView
                value={generatedCode}
                language={CODE_VIEW_LANGUAGE[codeLanguage]}
                ariaLabel={t("generateCode")}
              />
            </div>
          </div>
          <DialogFooter className="shrink-0">
            <Button variant="ghost" onClick={() => setCodeOpen(false)}>
              {tCommon("actions.close")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDeleteDialog
        open={deleteOpen}
        title={t("delete")}
        description={t("deleteConfirm", { name: model.name })}
        onCancel={() => setDeleteOpen(false)}
        onConfirm={handleDelete}
      />
    </div>
  );
}

export default ModelTab;
