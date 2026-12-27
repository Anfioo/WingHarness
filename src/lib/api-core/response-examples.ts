/**
 * Helpers for the documented success / failure response examples extracted
 * from an OpenAPI 3.x or Swagger 2.0 operation.
 */
import type { ApiResponse, RequestDef } from "./types";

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

/** Add `responses` to a request while keeping its field order stable. */
export function withResponses(request: RequestDef, responses: ApiResponse[]): RequestDef {
  return {
    ...request,
    responses: responses.map((item) => ({
      ...item,
      examples: item.examples.map((example) => ({
        ...example,
        body: formatExampleBody(example.body),
      })),
    })),
  };
}
