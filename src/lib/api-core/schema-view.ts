/**
 * Pure operations over imported OpenAPI / Swagger data models: flattening a
 * schema's `$ref` / `allOf` into a readable field list and resolving a model's
 * representative example. Used by the workspace's Data Models tab.
 */
import type { ApiSchema } from "./types";

export interface SchemaField {
  name: string;
  /** Type name, e.g. `string`, `integer`, `User[]`, or `object`. */
  type: string;
  /** Whether the field appears in the schema's `required` list. */
  required: boolean;
  /** Description from the spec, when present. */
  description: string;
}

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Resolve a local `#/` `$ref` against the workspace's imported models. */
function resolveRef(ref: string, models: Map<string, ApiSchema>): JsonObject | null {
  if (!ref.startsWith("#/")) return null;
  const tail = ref.slice(2);
  const marker = tail.lastIndexOf("/");
  const name = marker >= 0 ? tail.slice(marker + 1) : tail;
  return models.get(name)?.schema ?? null;
}

/** Merge `allOf` parts so inherited fields appear on the model. */
function flatten(
  schema: JsonObject,
  models: Map<string, ApiSchema>,
  seen: Set<string>
): JsonObject {
  if (typeof schema.$ref === "string") {
    const ref = schema.$ref;
    if (seen.has(ref)) return {};
    const target = resolveRef(ref, models);
    if (!target) return {};
    const next = new Set(seen);
    next.add(ref);
    return flatten(target, models, next);
  }
  if (!Array.isArray(schema.allOf)) return schema;
  const properties: JsonObject = {};
  const required: string[] = [];
  for (const part of schema.allOf) {
    const sub = flatten(part as JsonObject, models, seen);
    if (isObject(sub.properties)) Object.assign(properties, sub.properties);
    if (Array.isArray(sub.required)) {
      for (const name of sub.required) if (typeof name === "string") required.push(name);
    }
  }
  if (isObject(schema.properties)) Object.assign(properties, schema.properties);
  if (Array.isArray(schema.required)) {
    for (const name of schema.required) if (typeof name === "string") required.push(name);
  }
  return { ...schema, properties, required: Array.from(new Set(required)), allOf: undefined };
}

/** Human-readable type label for one property schema. */
function typeLabel(node: unknown, models: Map<string, ApiSchema>): string {
  if (!isObject(node)) return "any";
  if (typeof node.$ref === "string") {
    const ref = node.$ref;
    const tail = ref.slice(2);
    const marker = tail.lastIndexOf("/");
    return marker >= 0 ? tail.slice(marker + 1) : tail;
  }
  const type = Array.isArray(node.type)
    ? node.type.find((entry) => typeof entry === "string" && entry !== "null")
    : typeof node.type === "string"
      ? node.type
      : null;
  if (type === "array") {
    return `${typeLabel(node.items, models)}[]`;
  }
  if (type === "object" || isObject(node.properties)) {
    return "object";
  }
  if (typeof type === "string") return type;
  if (isObject(node.oneOf) || Array.isArray(node.oneOf)) return "oneOf";
  if (Array.isArray(node.anyOf)) return "anyOf";
  return "any";
}

/** The flattened field list for one data model. */
export function schemaFields(schema: ApiSchema, models: ApiSchema[]): SchemaField[] {
  const index = new Map(models.map((item) => [item.name, item]));
  const resolved = flatten(schema.schema, index, new Set());
  if (!isObject(resolved.properties)) return [];
  const required = new Set(
    Array.isArray(resolved.required)
      ? resolved.required.filter((item): item is string => typeof item === "string")
      : []
  );
  return Object.entries(resolved.properties).map(([name, raw]) => {
    const prop = isObject(raw) ? raw : {};
    return {
      name,
      type: typeLabel(prop, index),
      required: required.has(name),
      description: typeof prop.description === "string" ? prop.description : "",
    };
  });
}

/** Representative JSON example for one data model, with `$ref` cycles cut off. */
export function schemaExample(schema: ApiSchema, models: ApiSchema[]): string {
  const index = new Map(models.map((item) => [item.name, item]));
  const build = (node: unknown, seen: Set<string>): unknown => {
    if (!isObject(node)) return null;
    if (typeof node.$ref === "string") {
      const ref = node.$ref;
      if (seen.has(ref)) return null;
      const target = resolveRef(ref, index);
      if (!target) return null;
      const next = new Set(seen);
      next.add(ref);
      return build(target, next);
    }
    const resolved = flatten(node, index, seen);
    if (resolved.example !== undefined) return resolved.example;
    const enumValues = Array.isArray(resolved.enum) ? resolved.enum : [];
    if (enumValues.length > 0) return enumValues[0];
    const type = Array.isArray(resolved.type)
      ? resolved.type.find((entry) => typeof entry === "string" && entry !== "null")
      : resolved.type;
    if (type === "array" || resolved.items !== undefined) {
      const item = build(resolved.items, seen);
      return item === null ? [] : [item];
    }
    if (type === "object" || isObject(resolved.properties)) {
      const out: JsonObject = {};
      for (const [key, value] of Object.entries(
        isObject(resolved.properties) ? resolved.properties : {}
      )) {
        out[key] = build(value, seen);
      }
      return out;
    }
    if (type === "integer" || type === "number") return 0;
    if (type === "boolean") return false;
    if (type === "string") {
      switch (resolved.format) {
        case "date-time":
          return "1970-01-01T00:00:00Z";
        case "date":
          return "1970-01-01";
        case "email":
          return "user@example.com";
        case "uri":
        case "url":
          return "https://example.com";
        case "uuid":
          return "00000000-0000-0000-0000-000000000000";
        default:
          return "";
      }
    }
    return null;
  };
  try {
    return JSON.stringify(build(schema.schema, new Set()), null, 2);
  } catch {
    return "{}";
  }
}
