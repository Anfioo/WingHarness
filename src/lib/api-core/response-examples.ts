/**
 * Helpers for the documented success / failure response examples extracted
 * from an OpenAPI 3.x or Swagger 2.0 operation.
 */
import type { ApiResponseExample, RequestDef } from "./types";

/** Add `responseExamples` to a request while keeping its field order stable. */
export function withResponseExamples(
  request: RequestDef,
  responseExamples: ApiResponseExample[]
): RequestDef {
  return { ...request, responseExamples };
}
