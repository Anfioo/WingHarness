// TypeScript declarations for the first-party Kivo helper shims.

export const REQUEST_MODES: {
  HTTP: "http";
  GRAPHQL: "graphql";
  SSE: "sse";
  GRPC: "grpc";
  WEBSOCKET: "websocket";
  SOCKET_IO: "socketio";
};

export interface KivoOAuth2State {
  grantType: string;
  authUrl: string;
  tokenUrl: string;
  callbackUrl: string;
  clientId: string;
  clientSecret: string;
  scope: string;
  audience: string;
  resource: string;
  authorizationCode: string;
  accessToken: string;
  refreshToken: string;
  tokenType: string;
  expiresAt: string;
  username: string;
  password: string;
  usePkce: boolean;
  codeVerifier: string;
  state: string;
  clientAuthMethod: string;
  extraTokenParams: Array<{ key: string; value: string; enabled: boolean }>;
  lastError: string;
  lastWarning: string;
  lastStatus: string;
}

export interface KivoNormalizedAuth {
  type: string;
  token: string;
  username: string;
  password: string;
  jwtToken: string;
  digestRealm: string;
  digestNonce: string;
  digestQop: string;
  digestAlgorithm: string;
  customScheme: string;
  customValue: string;
  apiKeyName: string;
  apiKeyValue: string;
  apiKeyIn: string;
  oauth2: KivoOAuth2State;
  [key: string]: unknown;
}

export function normalizeAuthState(auth: unknown): KivoNormalizedAuth;

export function resolveTemplateVariables(
  value: unknown,
  mergedEnv?: Record<string, unknown>,
  options?: { preserveUnknown?: boolean }
): string;
