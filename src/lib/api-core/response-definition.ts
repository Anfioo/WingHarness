/**
 * Pure operations over structured response definitions and minimal JSON Schema
 * validation. All functions are immutable and free of React / DOM dependencies.
 */
import { indexModels, refName, resolveRef, resolveSchemaNode, schemaExample } from "./schema-view";
import type { ApiResponse, ApiResponseExample, ApiSchema } from "./types";

type JsonObject = Record<string, unknown>;

/** A single validation failure, located by a JSON path such as `$.items[0].id`. */
export interface ValidationError {
  path: string;
  message: string;
}

/** Result of validating a response body against one schema. */
export interface ValidationResult {
  ok: boolean;
  errors: ValidationError[];
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Pretty-print a response example body when it is compact JSON. */
export function formatExampleBody(body: string): string {
  const trimmed = body.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return body;
  try {
    return JSON.stringify(JSON.parse(trimmed), null, 2);
  } catch {
    return body;
  }
}

/** Find one response definition by status code (or `"default"`). */
export function findResponse(responses: ApiResponse[], status: string): ApiResponse | undefined {
  return responses.find((item) => item.status === status);
}

/** Insert or replace one response by status code, preserving the input order. */
export function upsertResponse(responses: ApiResponse[], response: ApiResponse): ApiResponse[] {
  const index = responses.findIndex((item) => item.status === response.status);
  if (index < 0) return [...responses, response];
  return responses.map((item, at) => (at === index ? response : item));
}

/** Remove one response by status code. */
export function removeResponse(responses: ApiResponse[], status: string): ApiResponse[] {
  return responses.filter((item) => item.status !== status);
}

/** Insert or replace one named example inside a status-code response. */
export function upsertExample(
  responses: ApiResponse[],
  status: string,
  example: ApiResponseExample
): ApiResponse[] {
  return responses.map((item) => {
    if (item.status !== status) return item;
    const index = item.examples.findIndex((entry) => entry.name === example.name);
    const examples =
      index < 0
        ? [...item.examples, example]
        : item.examples.map((entry, at) => (at === index ? example : entry));
    return { ...item, examples };
  });
}

/** Remove one named example from a status-code response. */
export function removeExample(
  responses: ApiResponse[],
  status: string,
  name: string
): ApiResponse[] {
  return responses.map((item) =>
    item.status === status
      ? { ...item, examples: item.examples.filter((entry) => entry.name !== name) }
      : item
  );
}

/** Pick the first response whose status matches, falling back to `"default"`. */
export function responseForStatus(
  responses: ApiResponse[],
  status: string
): ApiResponse | undefined {
  return findResponse(responses, status) ?? findResponse(responses, "default");
}

/** Pick a named example from a response, falling back to its first example. */
export function exampleForResponse(
  response: ApiResponse | undefined,
  name?: string
): ApiResponseExample | undefined {
  if (!response || response.examples.length === 0) return undefined;
  if (name !== undefined) {
    const found = response.examples.find((item) => item.name === name);
    if (found) return found;
  }
  return response.examples[0];
}

/** Build an example body from a response's schema when the spec gives none. */
export function exampleBodyFromSchema(response: ApiResponse, models: ApiSchema[]): string {
  const schema = response.schema;
  if (Object.keys(schema).length === 0) return "";
  const name = typeof schema.$ref === "string" ? refName(schema.$ref) : "";
  const model = name ? models.find((item) => item.name === name) : undefined;
  const source = model ?? { name: "", schema };
  const text = schemaExample(source, models);
  return text === "null" ? "" : text;
}

const BODY_ERROR_PATH = "$";

/** Validate a response body against a schema using minimal required/type/enum rules. */
export function validateResponse(
  schema: JsonObject,
  bodyText: string | null,
  models: ApiSchema[]
): ValidationResult {
  let body: unknown;
  try {
    body = JSON.parse(bodyText ?? "");
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      errors: [{ path: BODY_ERROR_PATH, message: `Invalid JSON body: ${detail}` }],
    };
  }

  const index = indexModels(models);
  const errors: ValidationError[] = [];
  validateNode(body, schema, index, new Set(), BODY_ERROR_PATH, errors);
  return { ok: errors.length === 0, errors };
}

/** JSON value type of a parsed body node. */
function valueType(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

/** Whether a JSON value satisfies one of the basic schema types. */
function matchesType(value: unknown, expected: string): boolean {
  switch (expected) {
    case "string":
    case "boolean":
    case "array":
    case "object":
      return valueType(value) === expected;
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "null":
      return value === null;
    default:
      return true;
  }
}

/** Expected type names from a schema's `type` field (string or OpenAPI 3.1 array). */
function expectedTypes(schema: JsonObject): string[] {
  if (typeof schema.type === "string") return [schema.type];
  if (Array.isArray(schema.type)) {
    return schema.type.filter((item): item is string => typeof item === "string");
  }
  if (isObject(schema.properties)) return ["object"];
  if (schema.items !== undefined) return ["array"];
  return [];
}

/** Collect all same-level `enum` values from an `allOf` merge. */
function collectEnum(
  schema: JsonObject,
  models: Map<string, ApiSchema>,
  seen: Set<string>
): unknown[] {
  const values: unknown[] = [];
  if (Array.isArray(schema.enum)) values.push(...schema.enum);
  if (Array.isArray(schema.allOf)) {
    for (const part of schema.allOf) {
      if (!isObject(part)) continue;
      const resolved = resolveSchemaNode(part, models, seen);
      values.push(...collectEnum(resolved ?? part, models, seen));
    }
  }
  return values;
}

/** Recursively validate `value` against `schema`, accumulating path-qualified errors. */
function validateNode(
  value: unknown,
  schema: JsonObject,
  models: Map<string, ApiSchema>,
  seen: Set<string>,
  path: string,
  errors: ValidationError[]
): void {
  if (typeof schema.$ref === "string") {
    const ref = schema.$ref;
    if (seen.has(ref)) return;
    const target = resolveRef(ref, models);
    if (!target) return;
    const next = new Set(seen);
    next.add(ref);
    validateNode(value, target, models, next, path, errors);
    return;
  }

  if (Array.isArray(schema.allOf)) {
    for (const part of schema.allOf) {
      if (!isObject(part)) continue;
      validateNode(value, part, models, seen, path, errors);
    }
  }

  const types = expectedTypes(schema);
  if (types.length > 0 && !types.some((type) => matchesType(value, type))) {
    errors.push({
      path,
      message: `Expected ${types.join(" | ")}, got ${valueType(value)}`,
    });
    return;
  }

  const enumValues = collectEnum(schema, models, seen);
  if (enumValues.length > 0 && !enumValues.some((entry) => entry === value)) {
    errors.push({
      path,
      message: `Value must be one of ${enumValues.map((entry) => JSON.stringify(entry)).join(", ")}`,
    });
    return;
  }

  if (Array.isArray(value)) {
    if (isObject(schema.items)) {
      value.forEach((item, index) => {
        validateNode(item, schema.items as JsonObject, models, seen, `${path}[${index}]`, errors);
      });
    }
    return;
  }

  if (isObject(value)) {
    const required = Array.isArray(schema.required)
      ? schema.required.filter((entry): entry is string => typeof entry === "string")
      : [];
    for (const key of required) {
      if (!Object.prototype.hasOwnProperty.call(value, key) || value[key] === undefined) {
        errors.push({ path: `${path}.${key}`, message: "Required field is missing" });
      }
    }
    const properties = isObject(schema.properties) ? schema.properties : {};
    for (const [key, property] of Object.entries(properties)) {
      if (isObject(property) && Object.prototype.hasOwnProperty.call(value, key)) {
        validateNode(value[key], property, models, seen, `${path}.${key}`, errors);
      }
    }
  }
}
