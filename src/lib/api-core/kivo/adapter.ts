/**
 * Bridge between first-party `RequestDef` and Kivo's `http-ui.js` cURL and
 * 12-language code generation helpers.
 *
 * Kivo's request view is a superset (GraphQL / gRPC / OAuth fields); those
 * fields are dropped at this boundary so no Kivo-only state leaks into the
 * first-party workspace model.
 */
import {
  buildCurlCommand,
  generateCodeSnippet,
  parseCurlCommand,
  type KivoKeyValueRow,
  type KivoRequest,
  type KivoRequestExport,
  type KivoResolvedContext,
} from "@/lib/api-core/kivo/http-ui.js";
import type { Auth, BodyKind, KeyValue, RequestBody, RequestDef } from "@/lib/api-core/types";

/** The shape `buildRequestExport` / `buildCurlCommand` / `generateCodeSnippet` read. */
export interface KivoRequestView {
  name: string;
  method: string;
  url: string;
  queryParams: KeyValue[];
  headers: KeyValue[];
  bodyType: string;
  body: string;
  bodyRows: KivoKeyValueRow[];
  auth: KivoAuthView;
}

/** First-party auth projected into Kivo's authentication fields. */
export interface KivoAuthView {
  type: "none" | "bearer" | "basic" | "apikey";
  token: string;
  username: string;
  password: string;
  apiKeyIn: "header";
  apiKeyName: string;
  apiKeyValue: string;
}

/** Map a first-party body kind onto Kivo's `bodyType` vocabulary. */
function toKivoBodyType(kind: BodyKind): string {
  switch (kind) {
    case "json":
      return "json";
    case "form":
      return "form-urlencoded";
    case "multipart":
      return "form-data";
    case "raw":
      return "text";
    case "none":
      return "none";
  }
}

/** Map a Kivo `bodyType` back onto a first-party body kind. */
function fromKivoBodyType(bodyType: string): BodyKind {
  switch (bodyType) {
    case "json":
      return "json";
    case "form-urlencoded":
      return "form";
    case "form-data":
    case "multipart":
      return "multipart";
    default:
      return "raw";
  }
}

/** Serialize a first-party `RequestDef` into the shape `buildRequestExport` reads. */
export function toKivoRequestView(request: RequestDef): KivoRequestView {
  const headers = request.headers.filter((row) => row.enabled);
  const body = request.body;
  const bodyType = toKivoBodyType(body.kind);
  let bodyText = "";
  let bodyRows: KivoKeyValueRow[] = [];

  if (bodyType === "form-urlencoded" || bodyType === "form-data") {
    bodyRows = body.rows
      .filter((row) => row.enabled)
      .map((row) => ({
        key: row.key,
        value: row.value,
        enabled: true,
        fieldType: "text",
      }));
    if (bodyType === "form-data") {
      bodyRows = bodyRows.map((row) => ({
        ...row,
        fieldType: body.filePaths[row.key] ? "file" : "text",
        filePath: body.filePaths[row.key] ?? "",
      }));
    }
  } else if (bodyType !== "none") {
    bodyText = body.text;
    if (bodyType === "text" && body.rawContentType.trim()) {
      headers.push({
        key: "Content-Type",
        value: body.rawContentType,
        enabled: true,
      });
    }
  }

  const auth = request.auth;
  const authType: KivoAuthView["type"] =
    auth.kind === "bearer" || auth.kind === "basic" || auth.kind === "apiKey"
      ? auth.kind === "apiKey"
        ? "apikey"
        : auth.kind
      : "none";

  return {
    name: request.name,
    method: request.method.toUpperCase(),
    url: request.url,
    queryParams: request.params
      .filter((row) => row.enabled)
      .map((row) => ({ key: row.key, value: row.value, enabled: true })),
    headers,
    bodyType,
    body: bodyText,
    bodyRows,
    auth: {
      type: authType,
      token: auth.token,
      username: auth.username,
      password: auth.password,
      // First-party apiKey auth is always sent as a header.
      apiKeyIn: "header",
      apiKeyName: auth.apiKeyName,
      apiKeyValue: auth.apiKeyValue,
    },
  };
}

/** Convert `parseCurlCommand` output into a first-party `RequestDef`. */
export function fromCurlRequest(parsed: KivoRequest, name?: string): RequestDef {
  const rows = (rows: KivoKeyValueRow[] | undefined): KeyValue[] =>
    (Array.isArray(rows) ? rows : []).map((row) => ({
      key: String(row?.key ?? ""),
      value: String(row?.value ?? ""),
      enabled: true,
    }));

  const kind = fromKivoBodyType(String(parsed?.bodyType ?? "none"));
  let bodyRows = rows(parsed?.bodyRows);
  if (kind === "form" && bodyRows.length === 0 && String(parsed?.body ?? "")) {
    // `parseCurlCommand` stores form-encoded text in `body`, not `bodyRows`.
    bodyRows = Array.from(new URLSearchParams(String(parsed.body)), ([key, value]) => ({
      key,
      value,
      enabled: true,
    }));
  }
  const body: RequestBody = {
    kind,
    text: kind === "json" || kind === "raw" ? String(parsed?.body ?? "") : "",
    rows: kind === "form" || kind === "multipart" ? bodyRows : [],
    filePaths: {},
    rawContentType: kind === "raw" ? "text/plain" : "",
  };

  const auth: Auth = {
    kind: "none",
    token: "",
    username: "",
    password: "",
    apiKeyName: "",
    apiKeyValue: "",
  };

  return {
    id: crypto.randomUUID(),
    name: name || String(parsed?.name || "Imported cURL Request"),
    method: String(parsed?.method || "GET").toUpperCase(),
    url: String(parsed?.url ?? ""),
    params: rows(parsed?.queryParams),
    headers: rows(parsed?.headers),
    body,
    auth,
    variables: [],
    timeoutMs: null,
    followRedirects: null,
  };
}

/** Convert a `RequestDef` into the request object consumed by `http-ui.js`. */
export function codegenRequest(request: RequestDef, envVars?: Record<string, string>): unknown {
  const view = toKivoRequestView(request);
  if (envVars && Object.keys(envVars).length > 0) {
    return { ...view, envVars: { merged: { ...envVars } } };
  }
  return view;
}

/** Parse a cURL command into a first-party `RequestDef`, or `null` if unparseable. */
export function parseCurlRequest(curl: string): RequestDef | null {
  const command = String(curl || "").trim();
  if (!/^curl(?:\s|$)/i.test(command)) return null;
  const parsed: KivoRequest | null = parseCurlCommand(command);
  if (!parsed || !parsed.url) return null;
  return fromCurlRequest(parsed);
}

/** Build a cURL command from a first-party `RequestDef`. */
export function buildCurlCommandFromRequest(request: RequestDef): string {
  return buildCurlCommand(toKivoRequestView(request));
}

/** Generate a code snippet in one of the 12 Kivo languages from a `RequestDef`. */
export function generateCodeSnippetFromRequest(
  request: RequestDef,
  language: string,
  envVars?: Record<string, string>
): string {
  const context: KivoResolvedContext | null = envVars ? { envVars: { merged: envVars } } : null;
  return generateCodeSnippet(codegenRequest(request), language, context);
}

/** Return the flattened export shape for a `RequestDef`, for callers that inspect it. */
export function toKivoRequestExport(request: RequestDef): KivoRequestExport {
  const view = toKivoRequestView(request);
  return {
    name: view.name,
    method: view.method,
    url: view.url,
    bodyType: view.bodyType,
    headers: {},
    body: view.body,
    hasBody: Boolean(view.body),
  };
}
