/**
 * Pure model code generators: turn one or more `ApiSchema` definitions into
 * TypeScript, Go, Java or Python type declarations without any external tool.
 */
import { indexModels, resolveRef } from "./schema-view";
import type { ApiSchema } from "./types";

export type ModelCodeLanguage = "typescript" | "go" | "java" | "python";

export const MODEL_CODE_LANGUAGES: readonly ModelCodeLanguage[] = [
  "typescript",
  "go",
  "java",
  "python",
];

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A schema's declared type, or `object` when it has properties. */
function schemaType(schema: JsonObject): string {
  const raw = schema.type;
  const type = Array.isArray(raw)
    ? raw.find((entry) => typeof entry === "string" && entry !== "null")
    : typeof raw === "string"
      ? raw
      : null;
  if (type) return type;
  if (isObject(schema.properties)) return "object";
  if (schema.items !== undefined) return "array";
  return "any";
}

/** Model name referenced by a local `$ref`, or `""` when it is not a local ref. */
function refNameOf(ref: string): string {
  if (ref.startsWith("#/")) {
    const segments = ref
      .slice(2)
      .split("/")
      .map((segment) => segment.replace(/~1/g, "/").replace(/~0/g, "~"));
    return segments[segments.length - 1] ?? "";
  }
  return ref;
}

/** Merge `allOf` parts into one object schema, keeping the other keywords. */
function flattenAllOf(
  schema: JsonObject,
  models: Map<string, ApiSchema>,
  seen: Set<string>
): JsonObject | null {
  let node: JsonObject | null = schema;
  const guard = new Set(seen);
  while (node && typeof node.$ref === "string") {
    const ref = node.$ref;
    if (guard.has(ref)) return null;
    guard.add(ref);
    node = resolveRef(ref, models);
  }
  if (!node) return null;
  if (!Array.isArray(node.allOf)) return node;

  const properties: JsonObject = {};
  const required: string[] = [];
  for (const part of node.allOf) {
    const sub = flattenAllOf(isObject(part) ? part : {}, models, guard);
    if (!sub) continue;
    if (isObject(sub.properties)) Object.assign(properties, sub.properties);
    if (Array.isArray(sub.required)) {
      for (const key of sub.required) if (typeof key === "string") required.push(key);
    }
  }
  if (isObject(node.properties)) Object.assign(properties, node.properties);
  if (Array.isArray(node.required)) {
    for (const key of node.required) if (typeof key === "string") required.push(key);
  }
  const merged: JsonObject = { ...node, type: "object", properties };
  merged.required = Array.from(new Set(required));
  delete merged.allOf;
  return merged;
}

/** Sanitize a schema name into a valid identifier for the target language. */
function identifier(name: string, fallback: string): string {
  const cleaned = name.replace(/[^A-Za-z0-9_$]+/g, "_").replace(/^[^A-Za-z_$]+/, "");
  return cleaned || fallback;
}

/** UpperCamelCase type name. */
function typeName(name: string, fallback: string): string {
  const base = identifier(name, fallback);
  return base.charAt(0).toUpperCase() + base.slice(1);
}

/** lowerCamelCase field name. */
function camelField(name: string): string {
  const cleaned = identifier(name, "field");
  return cleaned.charAt(0).toLowerCase() + cleaned.slice(1);
}

/** Escaped string literal for generated code. */
function quote(value: string): string {
  return JSON.stringify(value);
}

// --- TypeScript ---------------------------------------------------------------

function tsType(node: unknown, models: Map<string, ApiSchema>, seen: Set<string>): string {
  if (!isObject(node)) return "unknown";
  if (typeof node.$ref === "string") {
    const ref = refNameOf(node.$ref);
    return ref ? typeName(ref, "Model") : "unknown";
  }
  if (Array.isArray(node.oneOf) || Array.isArray(node.anyOf)) {
    const parts = (Array.isArray(node.oneOf) ? node.oneOf : node.anyOf) as unknown[];
    const types = parts.map((part) => tsType(part, models, seen));
    return types.length > 0 ? types.join(" | ") : "unknown";
  }
  const enumValues = Array.isArray(node.enum) ? node.enum : [];
  if (enumValues.length > 0 && enumValues.every((item) => typeof item === "string")) {
    return enumValues.map((item) => quote(item)).join(" | ");
  }
  const type = schemaType(node);
  switch (type) {
    case "array":
      return `${tsType(node.items, models, seen)}[]`;
    case "object":
      return "Record<string, unknown>";
    case "string":
      return "string";
    case "integer":
    case "number":
      return "number";
    case "boolean":
      return "boolean";
    case "null":
      return "null";
    default:
      return "unknown";
  }
}

function generateTypeScript(models: ApiSchema[], index: Map<string, ApiSchema>): string {
  const blocks: string[] = [];
  for (const model of models) {
    const schema = flattenAllOf(model.schema, index, new Set());
    if (!schema) continue;
    const lines: string[] = [];
    if (typeof schema.description === "string" && schema.description !== "") {
      lines.push(`/** ${schema.description.replace(/\*\//g, "* /")} */`);
    }
    lines.push(`export interface ${typeName(model.name, "Model")} {`);
    const properties = isObject(schema.properties) ? schema.properties : {};
    const required = new Set(
      Array.isArray(schema.required)
        ? schema.required.filter((entry): entry is string => typeof entry === "string")
        : []
    );
    for (const [key, raw] of Object.entries(properties)) {
      const prop = isObject(raw) ? raw : {};
      if (typeof prop.description === "string" && prop.description !== "") {
        lines.push(`  /** ${prop.description.replace(/\*\//g, "* /")} */`);
      }
      lines.push(
        `  ${quote(key)}${required.has(key) ? "" : "?"}: ${tsType(prop, index, new Set())};`
      );
    }
    lines.push("}");
    blocks.push(lines.join("\n"));
  }
  return blocks.join("\n\n");
}

// --- Go -----------------------------------------------------------------------

function goType(node: unknown, models: Map<string, ApiSchema>, seen: Set<string>): string {
  if (!isObject(node)) return "any";
  if (typeof node.$ref === "string") {
    const ref = refNameOf(node.$ref);
    return ref ? typeName(ref, "Model") : "any";
  }
  if (Array.isArray(node.oneOf) || Array.isArray(node.anyOf)) return "any";
  const type = schemaType(node);
  switch (type) {
    case "array":
      return `[]${goType(node.items, models, seen)}`;
    case "object":
      return "map[string]any";
    case "string":
      return "string";
    case "integer":
      return node.format === "int64" ? "int64" : "int";
    case "number":
      return "float64";
    case "boolean":
      return "bool";
    default:
      return "any";
  }
}

function goImportNeeded(models: ApiSchema[], index: Map<string, ApiSchema>): boolean {
  return models.some((model) => {
    const schema = flattenAllOf(model.schema, index, new Set());
    if (!isObject(schema) || !isObject(schema.properties)) return false;
    return Object.values(schema.properties).some(
      (raw) => isObject(raw) && typeof raw.format === "string" && raw.format.startsWith("date")
    );
  });
}

function generateGo(models: ApiSchema[], index: Map<string, ApiSchema>): string {
  const blocks: string[] = [];
  if (goImportNeeded(models, index)) {
    blocks.push('import "time"');
  }
  for (const model of models) {
    const schema = flattenAllOf(model.schema, index, new Set());
    if (!schema) continue;
    const lines: string[] = [];
    if (typeof schema.description === "string" && schema.description !== "") {
      lines.push(`// ${typeName(model.name, "Model")} ${schema.description.replace(/\n/g, " ")}`);
    }
    lines.push(`type ${typeName(model.name, "Model")} struct {`);
    const properties = isObject(schema.properties) ? schema.properties : {};
    for (const [key, raw] of Object.entries(properties)) {
      const prop = isObject(raw) ? raw : {};
      let type = goType(prop, index, new Set());
      if (schemaType(prop) === "string" && typeof prop.format === "string") {
        if (prop.format === "date-time" || prop.format === "date") type = "time.Time";
      }
      const tag = `json:${quote(key)}`;
      const comment =
        typeof prop.description === "string" && prop.description !== ""
          ? ` // ${prop.description.replace(/\n/g, " ")}`
          : "";
      lines.push(`  ${typeName(key, "Field")} ${type} \`${tag}\`${comment}`);
    }
    lines.push("}");
    blocks.push(lines.join("\n"));
  }
  return blocks.join("\n\n");
}

// --- Java ---------------------------------------------------------------------

function javaBoxed(type: string): string {
  switch (type) {
    case "int":
      return "Integer";
    case "long":
      return "Long";
    case "double":
      return "Double";
    case "boolean":
      return "Boolean";
    default:
      return type;
  }
}

function javaType(node: unknown, models: Map<string, ApiSchema>, seen: Set<string>): string {
  if (!isObject(node)) return "Object";
  if (typeof node.$ref === "string") {
    const ref = refNameOf(node.$ref);
    return ref ? typeName(ref, "Model") : "Object";
  }
  if (Array.isArray(node.oneOf) || Array.isArray(node.anyOf)) return "Object";
  const enumValues = Array.isArray(node.enum) ? node.enum : [];
  const type = schemaType(node);
  switch (type) {
    case "array":
      return `List<${javaBoxed(javaType(node.items, models, seen))}>`;
    case "object":
      return "Map<String, Object>";
    case "string":
      return enumValues.length > 0 ? typeName("", "Enum") : "String";
    case "integer":
      return node.format === "int64" ? "Long" : "Integer";
    case "number":
      return "Double";
    case "boolean":
      return "Boolean";
    default:
      return "Object";
  }
}

function generateJava(models: ApiSchema[], index: Map<string, ApiSchema>): string {
  const blocks: string[] = [];
  for (const model of models) {
    const schema = flattenAllOf(model.schema, index, new Set());
    if (!schema) continue;
    const name = typeName(model.name, "Model");
    const lines: string[] = [];
    if (typeof schema.description === "string" && schema.description !== "") {
      lines.push(`/** ${schema.description.replace(/\*\//g, "* /")} */`);
    }
    lines.push(`public class ${name} {`);
    const properties = isObject(schema.properties) ? schema.properties : {};
    for (const [key, raw] of Object.entries(properties)) {
      const prop = isObject(raw) ? raw : {};
      if (typeof prop.description === "string" && prop.description !== "") {
        lines.push(`  /** ${prop.description.replace(/\*\//g, "* /")} */`);
      }
      lines.push(`  private ${javaType(prop, index, new Set())} ${camelField(key)};`);
    }
    for (const [key, raw] of Object.entries(properties)) {
      const prop = isObject(raw) ? raw : {};
      const field = camelField(key);
      const type = javaType(prop, index, new Set());
      const getter = `get${field.charAt(0).toUpperCase()}${field.slice(1)}`;
      const setter = `set${field.charAt(0).toUpperCase()}${field.slice(1)}`;
      lines.push(`  public ${type} ${getter}() { return ${field}; }`);
      lines.push(`  public void ${setter}(${type} ${field}) { this.${field} = ${field}; }`);
    }
    lines.push("}");
    blocks.push(lines.join("\n"));
  }
  return blocks.join("\n\n");
}

// --- Python -------------------------------------------------------------------

function pythonType(node: unknown, models: Map<string, ApiSchema>, seen: Set<string>): string {
  if (!isObject(node)) return "Any";
  if (typeof node.$ref === "string") {
    const ref = refNameOf(node.$ref);
    return ref ? typeName(ref, "Model") : "Any";
  }
  if (Array.isArray(node.oneOf) || Array.isArray(node.anyOf)) return "Any";
  const type = schemaType(node);
  switch (type) {
    case "array":
      return `list[${pythonType(node.items, models, seen)}]`;
    case "object":
      return "dict[str, Any]";
    case "string":
      return "str";
    case "integer":
      return "int";
    case "number":
      return "float";
    case "boolean":
      return "bool";
    case "null":
      return "None";
    default:
      return "Any";
  }
}

function generatePython(models: ApiSchema[], index: Map<string, ApiSchema>): string {
  const blocks: string[] = ["from typing import Any"];
  for (const model of models) {
    const schema = flattenAllOf(model.schema, index, new Set());
    if (!schema) continue;
    const lines: string[] = [];
    const name = typeName(model.name, "Model");
    if (typeof schema.description === "string" && schema.description !== "") {
      lines.push(`"""${schema.description}"""`);
    }
    lines.push(`class ${name}:`);
    const properties = isObject(schema.properties) ? schema.properties : {};
    if (Object.keys(properties).length === 0) {
      lines.push("    pass");
    } else {
      for (const [key, raw] of Object.entries(properties)) {
        const prop = isObject(raw) ? raw : {};
        const type = pythonType(prop, index, new Set());
        const comment =
          typeof prop.description === "string" && prop.description !== ""
            ? `  # ${prop.description.replace(/\n/g, " ")}`
            : "";
        lines.push(`    ${identifier(key, "field")}: ${type}${comment}`);
      }
    }
    blocks.push(lines.join("\n"));
  }
  return blocks.join("\n\n");
}

/** Generate model declarations in the requested language. */
export function generateModelCode(models: ApiSchema[], language: ModelCodeLanguage): string {
  const index = indexModels(models);
  switch (language) {
    case "typescript":
      return generateTypeScript(models, index);
    case "go":
      return generateGo(models, index);
    case "java":
      return generateJava(models, index);
    case "python":
      return generatePython(models, index);
  }
}
