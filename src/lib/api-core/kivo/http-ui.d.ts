// TypeScript declarations for the copied Kivo `http-ui.js` module.
// Adapted from Kivo v0.4.1 (10a6e48), Copyright (c) 2026 TrisH0x2A, MIT License.
// See licenses/Kivo-LICENSE.txt and src-tauri/api-core/UPSTREAM.md.

/** An editable key/value row as used by Kivo's request model. */
export interface KivoKeyValueRow {
  key: string;
  value: string;
  enabled: boolean;
  fieldType?: string;
  filePath?: string;
}

/** Kivo's auth object; only the fields read by http-ui.js are required. */
export interface KivoAuth {
  type: string;
  token?: string;
  username?: string;
  password?: string;
  jwtToken?: string;
  customScheme?: string;
  customValue?: string;
  apiKeyIn?: string;
  apiKeyName?: string;
  apiKeyValue?: string;
  oauth2?: {
    accessToken?: string;
    tokenType?: string;
    extraTokenParams?: KivoKeyValueRow[];
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/** Request object produced by parseCurlCommand and consumed by http-ui.js. */
export interface KivoRequest {
  name: string;
  requestMode: string;
  method: string;
  url: string;
  queryParams: KivoKeyValueRow[];
  headers: KivoKeyValueRow[];
  bodyType: string;
  body: string;
  bodyRows: KivoKeyValueRow[];
  bodyFilePath: string;
  graphqlVariables: string;
  activeEditorTab: string;
}

/** Flattened request passed to buildCurlCommand and generateCodeSnippet. */
export interface KivoRequestExport {
  name: string;
  method: string;
  url: string;
  bodyType: string;
  headers: Record<string, string>;
  body: string;
  hasBody: boolean;
}

/** Payload built for Kivo's HTTP client (kept for type completeness). */
export interface KivoRequestPayload {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string | null;
  bodyFilePath: string | null;
  bodyRows: KivoKeyValueRow[];
  workspaceName: string;
  collectionName: string;
  authType: string;
  inheritHeaders: boolean;
  disableUserAgent: boolean;
  useCookieJar: boolean;
  timeoutMs: number;
  authPayload: Record<string, unknown> | null;
  proxyMode: string;
  proxyHttp: string;
  proxyHttps: string;
  noProxy: string;
  clientCertificatePath: string;
  clientKeyPath: string;
}

/** Context accepted by buildResolvedRequestExport / buildCurlCommand / generateCodeSnippet. */
export interface KivoResolvedContext {
  envVars?: { merged?: Record<string, string> };
  collectionConfig?: {
    defaultAuth?: KivoAuth;
    defaultHeaders?: KivoKeyValueRow[];
  };
  inheritHeaders?: boolean;
}

/** A language option for the 12-language code generator. */
export interface KivoOption {
  value: string;
  label: string;
}

export const codegenLanguageOptions: KivoOption[];
export const requestBodyModes: KivoOption[];

export function getMethodTone(method: string): string;
export function normalizeUrl(value: unknown): string;
export function isBodyAllowed(method: string, bodyType: string): boolean;
export function getDefaultContentType(bodyType: string): string;
export function serializeHeaders(
  rows?: KivoKeyValueRow[],
  auth?: KivoAuth,
  bodyType?: string,
  explicitContentType?: string,
  resolveValue?: (value: unknown) => string
): Record<string, string>;
export function buildUrlWithParams(rawUrl: unknown, params?: KivoKeyValueRow[]): string;
export function buildRequestExport(request: unknown): KivoRequestExport;
export function buildResolvedRequestExport(
  request: unknown,
  context?: KivoResolvedContext
): KivoRequestExport;
export function buildRequestPayload(
  request: unknown,
  workspaceName?: string,
  collectionName?: string
): KivoRequestPayload;
export function parseCurlCommand(curlCommand: string, targetMode?: string): KivoRequest | null;
export function buildCurlCommand(request: unknown, context?: KivoResolvedContext | null): string;
export function generateCodeSnippet(
  request: unknown,
  language: string,
  context?: KivoResolvedContext | null
): string;
