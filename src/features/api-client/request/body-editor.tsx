import { Paperclip, X } from "lucide-react";
import { open } from "@tauri-apps/plugin-dialog";
import { useTranslation } from "react-i18next";
import { KeyValueTable } from "@/components/api-client/key-value-table";
import { Button } from "@/components/ui/button";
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
import { withBodyKind } from "@/lib/api-core/request-model";
import { refName, schemaExample, schemaFields } from "@/lib/api-core/schema-view";
import type { ApiSchema, BodyKind, KeyValue, RequestBody } from "@/lib/api-core/types";

/** The body kinds in picker order. */
const BODY_KINDS: readonly BodyKind[] = ["none", "json", "form", "multipart", "raw"];

/** Select value meaning "no model reference"; JSON stays inline. */
const NO_MODEL = "__none__";

/** The final path segment of a local file path. */
function fileName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

/** The model name a JSON body references through `$ref`, or `""`. */
function bodyRefName(text: string): string {
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      const ref = (parsed as Record<string, unknown>).$ref;
      if (typeof ref === "string") return refName(ref);
    }
  } catch {
    // Non-JSON text has no model reference.
  }
  return "";
}

export interface BodyEditorProps {
  body: RequestBody;
  /** Workspace data models available for a JSON body `$ref`. */
  models: ApiSchema[];
  onChange: (body: RequestBody) => void;
}

/** A read-only field overview for the data model a JSON body references. */
function ModelFieldsPreview({ model, models }: { model: ApiSchema; models: ApiSchema[] }) {
  const { t } = useTranslation("translation", { keyPrefix: "apiClient.schemas" });
  const fields = schemaFields(model, models);
  if (fields.length === 0) {
    return <p className="text-muted-foreground text-[11px]">{t("emptyFields")}</p>;
  }
  const example = schemaExample(model, models);
  return (
    <div className="border-border flex flex-col rounded-md border text-[11px]">
      <div className="text-muted-foreground grid grid-cols-[minmax(0,1fr)_auto_auto] gap-2 border-b px-2 py-1 text-[10px] font-medium">
        <span>{t("fields")}</span>
        <span>{t("type")}</span>
        <span>{t("required")}</span>
      </div>
      {fields.map((field) => (
        <div
          key={field.name}
          className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-2 px-2 py-0.5"
        >
          <span className="min-w-0 truncate font-mono" title={field.description || undefined}>
            {field.name}
          </span>
          <span className="text-muted-foreground font-mono">{field.type}</span>
          <span
            className={
              field.required ? "text-amber-600 dark:text-amber-500" : "text-muted-foreground"
            }
          >
            {field.required ? t("yes") : "—"}
          </span>
        </div>
      ))}
      {example !== "" && example !== "null" ? (
        <details className="border-t px-2 py-1">
          <summary className="text-muted-foreground cursor-pointer select-none">
            {t("example")}
          </summary>
          <pre className="mt-1 overflow-auto font-mono text-[11px]">{example}</pre>
        </details>
      ) : null}
    </div>
  );
}

/**
 * The Body tab: switch the body kind and edit the matching payload. `json`/`raw`
 * use a text area (raw also carries its content type), `form`/`multipart` use the
 * key/value grid, and each multipart row can pick a local file whose path is
 * recorded in `body.filePaths` under the field name.
 */
export function BodyEditor({ body, models, onChange }: BodyEditorProps) {
  const { t } = useTranslation("translation", { keyPrefix: "apiClient.request.body" });
  const { t: tCommon } = useTranslation("translation", { keyPrefix: "apiClient.common" });
  const { t: tSchemas } = useTranslation("translation", { keyPrefix: "apiClient.schemas" });

  const setRows = (rows: KeyValue[]) => onChange({ ...body, rows });

  const currentRef = body.kind === "json" ? bodyRefName(body.text) : "";
  const currentModel = currentRef
    ? (models.find((model) => model.name === currentRef) ?? null)
    : null;
  const refOptions =
    currentRef !== "" && !models.some((model) => model.name === currentRef)
      ? [currentRef, ...models.map((model) => model.name)]
      : models.map((model) => model.name);

  const pickFile = async (row: KeyValue) => {
    if (row.key.trim() === "") return;
    const selected = await open({ multiple: false, directory: false });
    if (typeof selected === "string") {
      onChange({ ...body, filePaths: { ...body.filePaths, [row.key]: selected } });
    }
  };

  const clearFile = (row: KeyValue) => {
    const next = { ...body.filePaths };
    delete next[row.key];
    onChange({ ...body, filePaths: next });
  };

  /** Per-row file affordance for multipart fields; the path lives in `filePaths`. */
  const renderFileExtra = (row: KeyValue) => {
    const path = row.key ? body.filePaths[row.key] : undefined;
    const canPick = row.key.trim() !== "";
    const pickLabel = canPick ? t("file") : t("fileHint");
    return (
      <>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className="shrink-0"
          disabled={!canPick}
          aria-label={pickLabel}
          title={pickLabel}
          onClick={() => void pickFile(row)}
        >
          <Paperclip className="size-3.5" />
        </Button>
        {path ? (
          <>
            <span className="text-muted-foreground max-w-24 truncate text-[11px]" title={path}>
              {fileName(path)}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="shrink-0"
              aria-label={t("clearFile")}
              title={t("clearFile")}
              onClick={() => clearFile(row)}
            >
              <X className="size-3" />
            </Button>
          </>
        ) : null}
      </>
    );
  };

  const kindLabel = (kind: BodyKind) =>
    kind === "none" ? tCommon("labels.none") : t(`kind.${kind}`);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <Label htmlFor="body-kind" className="text-xs">
          {t("label")}
        </Label>
        <Select
          value={body.kind}
          onValueChange={(value) => onChange(withBodyKind(body, value as BodyKind))}
        >
          <SelectTrigger id="body-kind" size="sm" className="w-44">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {BODY_KINDS.map((kind) => (
              <SelectItem key={kind} value={kind}>
                {kindLabel(kind)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {body.kind === "json" || body.kind === "raw" ? (
        <>
          {body.kind === "json" ? (
            <div className="flex items-center gap-2">
              <Label htmlFor="body-model-ref" className="text-xs">
                {tSchemas("refLabel")}
              </Label>
              <Select
                value={currentRef === "" ? NO_MODEL : currentRef}
                onValueChange={(value) => {
                  if (value === NO_MODEL) {
                    onChange({ ...body, text: "" });
                    return;
                  }
                  onChange({ ...body, text: JSON.stringify({ $ref: value }, null, 2) });
                }}
              >
                <SelectTrigger id="body-model-ref" size="sm" className="w-56">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_MODEL}>{tSchemas("refNone")}</SelectItem>
                  {refOptions.map((name) => (
                    <SelectItem key={name} value={name}>
                      {name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}
          <Textarea
            value={body.text}
            spellCheck={false}
            placeholder={body.kind === "json" ? t("jsonPlaceholder") : t("rawPlaceholder")}
            aria-label={t("label")}
            className="min-h-40 resize-y font-mono text-xs"
            onChange={(event) => onChange({ ...body, text: event.target.value })}
          />
          {body.kind === "json" && currentModel ? (
            <ModelFieldsPreview model={currentModel} models={models} />
          ) : null}
          {body.kind === "json" && currentRef !== "" && currentModel === null ? (
            <p className="text-muted-foreground text-[11px]">{tSchemas("noSchema")}</p>
          ) : null}
        </>
      ) : null}

      {body.kind === "raw" ? (
        <div className="flex items-center gap-2">
          <Label htmlFor="raw-content-type" className="text-xs">
            {t("contentType")}
          </Label>
          <Input
            id="raw-content-type"
            value={body.rawContentType}
            spellCheck={false}
            placeholder={t("contentTypePlaceholder")}
            className="h-8 max-w-64 text-xs"
            onChange={(event) => onChange({ ...body, rawContentType: event.target.value })}
          />
        </div>
      ) : null}

      {body.kind === "form" || body.kind === "multipart" ? (
        <KeyValueTable
          rows={body.rows}
          onChange={setRows}
          keyPlaceholder={t("keyPlaceholder")}
          valuePlaceholder={t("valuePlaceholder")}
          addLabel={t("addField")}
          renderRowExtra={body.kind === "multipart" ? renderFileExtra : undefined}
        />
      ) : null}
    </div>
  );
}

export default BodyEditor;
