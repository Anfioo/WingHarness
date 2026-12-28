/**
 * Code snippets for the response's Code tab, generated from the same resolved
 * request the engine actually sent (final URL + request headers + body), so
 * the snippet matches the response even when the draft has since been edited
 * or came from a different request.
 */
import { generateCodeSnippet } from "@/lib/api-core/kivo/http-ui.js";
import { toKivoRequestView, type KivoRequestView } from "@/lib/api-core/kivo/adapter";
import type { CodeletLanguage } from "@/components/codelet-view";
import type { RequestDef, SendRequest } from "@/lib/api-core/types";

/** The languages offered in the response's Code tab, paired with their editor grammar. */
export const RESPONSE_CODE_LANGUAGES: {
  value: string;
  grammar: CodeletLanguage;
}[] = [
  { value: "shell", grammar: "bash" },
  { value: "javascript", grammar: "javascript" },
  { value: "python", grammar: "python" },
  { value: "powershell", grammar: "powershell" },
  { value: "go", grammar: "go" },
  { value: "java", grammar: "java" },
  { value: "csharp", grammar: "cs" },
  { value: "php", grammar: "php" },
  { value: "ruby", grammar: "ruby" },
  { value: "swift", grammar: "swift" },
  { value: "c", grammar: "c" },
];

/** Convert the request behind the response into Kivo's input shape. */
function toSnippetView(request: RequestDef | SendRequest): KivoRequestView {
  return toKivoRequestView({
    ...request,
    name: "request",
    id: "",
    variables: [],
  });
}

/** Build a code snippet in one of Kivo's languages from the sent request. */
export function buildResponseCode(request: RequestDef | SendRequest, language: string): string {
  return generateCodeSnippet(toSnippetView(request), language);
}
