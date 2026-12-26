/**
 * Snippets for the response's Curl and Code tabs, generated from the same
 * resolved request the engine actually sent (final URL + request headers +
 * body), so the snippet matches the response even when the draft has since
 * been edited or came from a different request.
 */
import { buildCurlCommand, generateCodeSnippet } from "@/lib/api-core/kivo/http-ui.js";
import type { KivoRequestExport } from "@/lib/api-core/kivo/http-ui.js";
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

/** Flatten a request into the shape Kivo's curl and code generators consume. */
function toSnippetExport(request: RequestDef | SendRequest): KivoRequestExport {
  const enabledHeaders = request.headers
    .filter((row) => row.enabled && row.key.trim() !== "")
    .map((row) => ({ key: row.key.trim(), value: row.value.trim() }));

  // Auth is serialized into headers by the engine; mirror that here so a copied
  // snippet carries the same Authorization header without resolving `{{var}}`.
  const auth = request.auth;
  if (auth.kind === "bearer" && auth.token.trim() !== "") {
    enabledHeaders.push({ key: "Authorization", value: `Bearer ${auth.token.trim()}` });
  } else if (auth.kind === "basic" && (auth.username !== "" || auth.password !== "")) {
    const encoded = btoa(`${auth.username}:${auth.password}`);
    enabledHeaders.push({ key: "Authorization", value: `Basic ${encoded}` });
  } else if (auth.kind === "apiKey" && auth.apiKeyName.trim() !== "") {
    enabledHeaders.push({ key: auth.apiKeyName.trim(), value: auth.apiKeyValue });
  }

  const headers: Record<string, string> = {};
  for (const row of enabledHeaders) {
    if (!(row.key.toLowerCase() in headers)) headers[row.key] = row.value;
  }

  const body = request.body;
  let bodyText = "";
  if (body.kind === "json" || body.kind === "raw") {
    bodyText = body.text;
    if (body.kind === "raw" && body.rawContentType.trim() !== "" && !("content-type" in headers)) {
      headers["Content-Type"] = body.rawContentType.trim();
    }
  } else if (body.kind === "form") {
    const params = new URLSearchParams();
    for (const row of body.rows) {
      if (row.enabled && row.key.trim() !== "") params.append(row.key.trim(), row.value);
    }
    bodyText = params.toString();
    if (bodyText !== "" && !("content-type" in headers)) {
      headers["Content-Type"] = "application/x-www-form-urlencoded";
    }
  } else if (body.kind === "multipart") {
    const rows = body.rows.filter((row) => row.enabled && row.key.trim() !== "");
    if (rows.length > 0 && Object.keys(body.filePaths).length === 0) {
      const boundary = `----KivoBoundary${Math.random().toString(16).slice(2)}`;
      bodyText = rows
        .map((row) =>
          [
            `--${boundary}`,
            `Content-Disposition: form-data; name="${row.key.trim().replace(/"/g, '\\"')}"`,
            "",
            row.value,
          ].join("\r\n")
        )
        .concat(`--${boundary}--`)
        .join("\r\n");
      headers["Content-Type"] = `multipart/form-data; boundary=${boundary}`;
    }
  }

  return {
    name: "request",
    method: request.method.trim().toUpperCase() || "GET",
    url: request.url,
    bodyType: body.kind,
    headers,
    body: bodyText,
    hasBody: bodyText !== "",
  };
}

/** Build the cURL command for the request behind the response. */
export function buildResponseCurl(request: RequestDef | SendRequest): string {
  return buildCurlCommand(toSnippetExport(request));
}

/** Build a code snippet in one of Kivo's languages from the sent request. */
export function buildResponseCode(request: RequestDef | SendRequest, language: string): string {
  return generateCodeSnippet(toSnippetExport(request), language);
}
