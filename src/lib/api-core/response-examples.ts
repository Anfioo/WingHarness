/**
 * Helpers for the documented success / failure response examples extracted
 * from an OpenAPI 3.x or Swagger 2.0 operation.
 */
import type { ApiResponseExample, RequestDef } from "./types";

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

/** Add `responseExamples` to a request while keeping its field order stable. */
export function withResponseExamples(
  request: RequestDef,
  responseExamples: ApiResponseExample[]
): RequestDef {
  return {
    ...request,
    responseExamples: responseExamples.map((item) => ({
      ...item,
      body: formatExampleBody(item.body),
    })),
  };
}
