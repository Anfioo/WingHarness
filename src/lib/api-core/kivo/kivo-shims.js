// Adapted from Kivo v0.4.1 (10a6e48), Copyright (c) 2026 TrisH0x2A, MIT License.
// See licenses/Kivo-LICENSE.txt and src-tauri/api-core/UPSTREAM.md.
//
// Minimal shims for the three Kivo helper symbols imported by http-ui.js.
// They reuse the first-party template renderer instead of copying Kivo's
// OAuth, workspace-store, or dynamic-variable subsystems.
import { resolveTemplate } from "@/lib/api-core/template";

/** Request modes mirrored from Kivo's workspace store for parseCurlCommand. */
export const REQUEST_MODES = {
  HTTP: "http",
  GRAPHQL: "graphql",
  SSE: "sse",
  GRPC: "grpc",
  WEBSOCKET: "websocket",
  SOCKET_IO: "socketio",
};

/** Default OAuth2 state consumed by http-ui.js's read paths. */
function createDefaultOAuth2State() {
  return {
    grantType: "authorization_code",
    authUrl: "",
    tokenUrl: "",
    callbackUrl: "",
    clientId: "",
    clientSecret: "",
    scope: "",
    audience: "",
    resource: "",
    authorizationCode: "",
    accessToken: "",
    refreshToken: "",
    tokenType: "Bearer",
    expiresAt: "",
    username: "",
    password: "",
    usePkce: true,
    codeVerifier: "",
    state: "",
    clientAuthMethod: "basic",
    extraTokenParams: [],
    lastError: "",
    lastWarning: "",
    lastStatus: "",
  };
}

/** Default auth state matching Kivo's shape, with no OAuth flow attached. */
function createDefaultAuthState() {
  return {
    type: "none",
    token: "",
    username: "",
    password: "",
    jwtToken: "",
    digestRealm: "",
    digestNonce: "",
    digestQop: "auth",
    digestAlgorithm: "SHA-256",
    customScheme: "",
    customValue: "",
    apiKeyName: "",
    apiKeyValue: "",
    apiKeyIn: "header",
    oauth2: createDefaultOAuth2State(),
  };
}

/** Normalize a Kivo auth object so `type` and `oauth2` are always present. */
export function normalizeAuthState(auth) {
  const fallback = createDefaultAuthState();
  const next = auth && typeof auth === "object" ? auth : fallback;
  const extraTokenParams = Array.isArray(next.oauth2?.extraTokenParams)
    ? next.oauth2.extraTokenParams.map((row) => ({
        key: row?.key ?? "",
        value: row?.value ?? "",
        enabled: row?.enabled ?? true,
      }))
    : [];

  return {
    ...fallback,
    ...next,
    oauth2: {
      ...fallback.oauth2,
      ...(next.oauth2 && typeof next.oauth2 === "object" ? next.oauth2 : {}),
      extraTokenParams,
    },
  };
}

/**
 * Resolve `{{var}}` placeholders against an environment map.
 *
 * Kivo's default behavior replaces unknown variables with an empty string;
 * the first-party `resolveTemplate` leaves them verbatim so the UI can flag
 * them. Both paths are supported here: callers without `preserveUnknown` get
 * Kivo's behavior, and lookups are case-insensitive for env keys.
 */
export function resolveTemplateVariables(value, mergedEnv = {}, options = {}) {
  const text = String(value ?? "");
  const env = mergedEnv && typeof mergedEnv === "object" ? mergedEnv : {};
  const preserveUnknown = Boolean(options?.preserveUnknown);
  const normalizedEnv = Object.entries(env).reduce((acc, [key, entryValue]) => {
    const normalizedKey = String(key ?? "")
      .trim()
      .toLowerCase();
    if (normalizedKey && !(normalizedKey in acc)) {
      acc[normalizedKey] = String(entryValue ?? "");
    }
    return acc;
  }, {});

  return text.replace(/\{\{([^{}]*)\}\}/g, (full, rawKey) => {
    const key = String(rawKey ?? "").trim();
    if (key === "") return full;
    if (Object.prototype.hasOwnProperty.call(env, key)) return String(env[key] ?? "");
    const normalizedKey = key.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(normalizedEnv, normalizedKey)) {
      return normalizedEnv[normalizedKey];
    }
    // Dynamic variables are resolved by the first-party renderer.
    const dynamic = resolveTemplate(full, {});
    if (dynamic !== full) return dynamic;
    return preserveUnknown ? full : "";
  });
}
