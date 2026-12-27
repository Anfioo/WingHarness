import { useState } from "react";
import { CheckCircle2, FileSearch, Plus, Trash2, XCircle } from "lucide-react";
import { useTranslation } from "react-i18next";
import { EmptyPane } from "@/components/api-client/empty-pane";
import { KeyValueTable } from "@/components/api-client/key-value-table";
import { Badge } from "@/components/ui/badge";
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
import { refName } from "@/lib/api-core/schema-view";
import type { ApiResponse, ApiResponseExample, ApiSchema } from "@/lib/api-core/types";
import { cn } from "@/lib/utils";

export interface ResponsesTabProps {
  /** Structured response definitions of the selected request. */
  responses: ApiResponse[];
  /** Workspace data models available for `$ref` schemas. */
  models: ApiSchema[];
  /** Called with the whole next list on every edit. */
  onChange: (responses: ApiResponse[]) => void;
}

/** True for 2xx status codes, the documented success tone. */
function isSuccessStatus(status: string): boolean {
  return /^2\d\d$/.test(status);
}

/** A status entry is either a 3-digit HTTP status code or `"default"`. */
function isValidStatus(status: string): boolean {
  return status === "default" || /^[1-5]\d\d$/.test(status);
}

/** The model name a schema references through `$ref`, or `""` for inline schemas. */
function schemaRefName(schema: Record<string, unknown>): string {
  return typeof schema.$ref === "string" ? refName(schema.$ref) : "";
}

/** Whether a schema text buffer parses to a JSON object. */
function parseSchemaObject(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Invalid JSON stays in the buffer until the text parses.
  }
  return null;
}

/**
 * The request editor's Responses tab: a status-code list on the left and the
 * editor for the selected `ApiResponse` on the right (name, description,
 * content type, inline or model-referenced schema, headers and named examples).
 * Every edit flows through `onChange` to the store's `updateResponses`, which
 * marks the workspace dirty.
 */
export function ResponsesTab({ responses, models, onChange }: ResponsesTabProps) {
  const { t } = useTranslation("translation", { keyPrefix: "apiClient.responses" });
  const { t: tSchemas } = useTranslation("translation", { keyPrefix: "apiClient.schemas" });

  const [selectedStatus, setSelectedStatus] = useState<string | null>(responses[0]?.status ?? null);
  const [newStatus, setNewStatus] = useState("");
  const [addError, setAddError] = useState<string | null>(null);
  // Inline schema text is buffered per status so an invalid edit stays editable.
  const [schemaBuffer, setSchemaBuffer] = useState<{ status: string; text: string } | null>(null);

  const active = responses.find((item) => item.status === selectedStatus) ?? responses[0] ?? null;

  const updateSelected = (patch: Partial<ApiResponse>) => {
    if (!active) return;
    onChange(
      responses.map((item) => (item.status === active.status ? { ...item, ...patch } : item))
    );
  };

  const addResponse = () => {
    const status = newStatus.trim();
    if (!isValidStatus(status)) {
      setAddError(t("statusInvalid"));
      return;
    }
    if (responses.some((item) => item.status === status)) {
      setAddError(t("statusDuplicate", { status }));
      return;
    }
    const next: ApiResponse = {
      status,
      name: "",
      description: "",
      contentType: "application/json",
      schema: {},
      headers: [],
      examples: [],
    };
    onChange([...responses, next]);
    setSelectedStatus(status);
    setNewStatus("");
    setAddError(null);
  };

  const deleteSelected = () => {
    if (!active) return;
    const next = responses.filter((item) => item.status !== active.status);
    onChange(next);
    setSelectedStatus(next[0]?.status ?? null);
  };

  const currentRef = active ? schemaRefName(active.schema) : "";
  const schemaMode = currentRef === "" ? "inline" : "ref";
  const inlineText = !active
    ? ""
    : schemaBuffer?.status === active.status
      ? schemaBuffer.text
      : JSON.stringify(active.schema, null, 2);
  const inlineValid = active !== null && parseSchemaObject(inlineText) !== null;

  const onSchemaTextChange = (text: string) => {
    if (!active) return;
    setSchemaBuffer({ status: active.status, text });
    const parsed = parseSchemaObject(text);
    if (parsed) updateSelected({ schema: parsed });
  };

  const onSchemaModeChange = (mode: string) => {
    if (!active) return;
    setSchemaBuffer(null);
    if (mode === "ref") {
      const name = models[0]?.name ?? "";
      updateSelected({ schema: name === "" ? {} : { $ref: name } });
    } else {
      updateSelected({ schema: currentRef === "" ? active.schema : { type: "object" } });
    }
  };

  const updateExample = (index: number, patch: Partial<ApiResponseExample>) => {
    if (!active) return;
    updateSelected({
      examples: active.examples.map((example, at) =>
        at === index ? { ...example, ...patch } : example
      ),
    });
  };

  const addExample = () => {
    if (!active) return;
    const example: ApiResponseExample = {
      name: `example-${active.examples.length + 1}`,
      status: active.status,
      description: "",
      success: isSuccessStatus(active.status),
      body: "",
      contentType: active.contentType,
    };
    updateSelected({ examples: [...active.examples, example] });
  };

  const removeExample = (index: number) => {
    if (!active) return;
    updateSelected({ examples: active.examples.filter((_, at) => at !== index) });
  };

  const refOptions =
    currentRef !== "" && !models.some((item) => item.name === currentRef)
      ? [currentRef, ...models.map((item) => item.name)]
      : models.map((item) => item.name);

  return (
    <div className="flex h-full min-h-0 gap-3">
      <div className="border-border flex w-44 shrink-0 flex-col gap-2 border-r pr-2">
        <p className="text-muted-foreground text-[11px] font-medium">{t("title")}</p>
        <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-auto">
          {responses.length === 0 ? (
            <p className="text-muted-foreground text-[11px]">{t("empty")}</p>
          ) : (
            responses.map((item) => {
              const success = isSuccessStatus(item.status);
              const selectedItem = active?.status === item.status;
              return (
                <button
                  key={item.status}
                  type="button"
                  aria-pressed={selectedItem}
                  onClick={() => setSelectedStatus(item.status)}
                  className={cn(
                    "flex items-center gap-1.5 rounded px-1.5 py-1 text-left text-xs transition-colors",
                    selectedItem
                      ? "bg-muted text-foreground"
                      : "text-muted-foreground hover:bg-muted/50 hover:text-foreground"
                  )}
                >
                  {success ? (
                    <CheckCircle2
                      className="size-3 shrink-0 text-emerald-600 dark:text-emerald-400"
                      aria-hidden
                    />
                  ) : (
                    <XCircle
                      className="size-3 shrink-0 text-red-600 dark:text-red-400"
                      aria-hidden
                    />
                  )}
                  <span
                    className={cn(
                      "shrink-0 font-mono text-[11px]",
                      success
                        ? "text-emerald-600 dark:text-emerald-400"
                        : "text-red-600 dark:text-red-400"
                    )}
                  >
                    {item.status}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{item.name}</span>
                </button>
              );
            })
          )}
        </div>
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-1">
            <Input
              value={newStatus}
              spellCheck={false}
              placeholder={t("statusPlaceholder")}
              aria-label={t("status")}
              className="h-7 min-w-0 flex-1 text-xs"
              onChange={(event) => {
                setNewStatus(event.target.value);
                setAddError(null);
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                addResponse();
              }}
            />
            <Button
              type="button"
              variant="outline"
              size="icon-xs"
              className="shrink-0"
              aria-label={t("add")}
              title={t("add")}
              onClick={addResponse}
            >
              <Plus className="size-3.5" />
            </Button>
          </div>
          {addError ? (
            <p className="text-[11px] text-red-600 dark:text-red-400">{addError}</p>
          ) : null}
        </div>
      </div>

      <div className="min-h-0 min-w-0 flex-1 overflow-auto pr-1">
        {active === null ? (
          <EmptyPane
            icon={<FileSearch className="size-5" />}
            title={t("empty")}
            description={t("selectStatus")}
            className="h-full"
          />
        ) : (
          <div className="flex flex-col gap-3 pb-1">
            <div className="flex items-center gap-2">
              <Badge
                variant="outline"
                className={cn(
                  "font-mono text-[10px]",
                  isSuccessStatus(active.status)
                    ? "border-emerald-500/40 text-emerald-600 dark:text-emerald-400"
                    : "border-red-500/40 text-red-600 dark:text-red-400"
                )}
              >
                {active.status}
              </Badge>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="text-muted-foreground ml-auto shrink-0"
                aria-label={t("delete")}
                title={t("delete")}
                onClick={deleteSelected}
              >
                <Trash2 className="size-3.5" />
                {t("delete")}
              </Button>
            </div>

            <div className="flex flex-col gap-1">
              <Label htmlFor={`response-name-${active.status}`} className="text-xs">
                {t("name")}
              </Label>
              <Input
                id={`response-name-${active.status}`}
                value={active.name}
                spellCheck={false}
                placeholder={t("namePlaceholder")}
                className="h-8 text-xs"
                onChange={(event) => updateSelected({ name: event.target.value })}
              />
            </div>

            <div className="flex flex-col gap-1">
              <Label htmlFor={`response-description-${active.status}`} className="text-xs">
                {t("description")}
              </Label>
              <Textarea
                id={`response-description-${active.status}`}
                value={active.description}
                placeholder={t("descriptionPlaceholder")}
                className="min-h-16 resize-y text-xs"
                onChange={(event) => updateSelected({ description: event.target.value })}
              />
            </div>

            <div className="flex flex-col gap-1">
              <Label htmlFor={`response-content-type-${active.status}`} className="text-xs">
                {t("contentType")}
              </Label>
              <Input
                id={`response-content-type-${active.status}`}
                value={active.contentType}
                spellCheck={false}
                placeholder={t("contentTypePlaceholder")}
                className="h-8 max-w-64 text-xs"
                onChange={(event) => updateSelected({ contentType: event.target.value })}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <Label className="text-xs">{t("schema")}</Label>
                <Select
                  value={schemaMode}
                  disabled={models.length === 0}
                  onValueChange={onSchemaModeChange}
                >
                  <SelectTrigger
                    size="sm"
                    className="w-44"
                    aria-label={t("schemaMode")}
                    title={t("schemaMode")}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="inline">{t("schemaInline")}</SelectItem>
                    <SelectItem value="ref">{t("schemaRef")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {models.length === 0 ? (
                <p className="text-muted-foreground text-[11px]">{tSchemas("empty")}</p>
              ) : null}
              {schemaMode === "ref" ? (
                <Select
                  value={currentRef}
                  onValueChange={(name) => updateSelected({ schema: { $ref: name } })}
                >
                  <SelectTrigger size="sm" className="w-56" aria-label={tSchemas("refLabel")}>
                    <SelectValue placeholder={tSchemas("refLabel")} />
                  </SelectTrigger>
                  <SelectContent>
                    {refOptions.map((name) => (
                      <SelectItem key={name} value={name}>
                        {name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <>
                  <Textarea
                    value={inlineText}
                    spellCheck={false}
                    placeholder={t("schemaPlaceholder")}
                    aria-label={t("schema")}
                    aria-invalid={!inlineValid || undefined}
                    className="min-h-28 resize-y font-mono text-xs"
                    onChange={(event) => onSchemaTextChange(event.target.value)}
                  />
                  {inlineValid ? null : (
                    <p className="text-[11px] text-amber-600 dark:text-amber-500">
                      {t("schemaInvalid")}
                    </p>
                  )}
                </>
              )}
            </div>

            <div className="flex flex-col gap-1.5">
              <Label className="text-xs">{t("headers")}</Label>
              <KeyValueTable
                rows={active.headers}
                onChange={(headers) => updateSelected({ headers })}
              />
            </div>

            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <Label className="text-xs">{t("examples")}</Label>
                <Button type="button" variant="outline" size="xs" onClick={addExample}>
                  <Plus className="size-3.5" />
                  {t("addExample")}
                </Button>
              </div>
              {active.examples.length === 0 ? (
                <p className="text-muted-foreground text-[11px]">{t("noExamples")}</p>
              ) : (
                active.examples.map((example, index) => (
                  <div
                    key={index}
                    className="border-border flex flex-col gap-2 rounded-md border p-2"
                  >
                    <div className="flex items-center gap-2">
                      <Input
                        value={example.name}
                        spellCheck={false}
                        placeholder={t("exampleNamePlaceholder")}
                        aria-label={t("exampleName")}
                        className="h-8 min-w-0 flex-1 text-xs"
                        onChange={(event) => updateExample(index, { name: event.target.value })}
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        className="text-muted-foreground shrink-0"
                        aria-label={t("deleteExample")}
                        title={t("deleteExample")}
                        onClick={() => removeExample(index)}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                    <Input
                      value={example.description}
                      placeholder={t("exampleDescription")}
                      aria-label={t("exampleDescription")}
                      className="h-8 text-xs"
                      onChange={(event) =>
                        updateExample(index, { description: event.target.value })
                      }
                    />
                    <Textarea
                      value={example.body}
                      spellCheck={false}
                      placeholder={t("exampleBody")}
                      aria-label={t("exampleBody")}
                      className="min-h-24 resize-y font-mono text-xs"
                      onChange={(event) => updateExample(index, { body: event.target.value })}
                    />
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default ResponsesTab;
