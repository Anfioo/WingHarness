import { describe, expect, it } from "vitest";
import {
  buildCurlCommand,
  codegenLanguageOptions,
  generateCodeSnippet,
  parseCurlCommand,
} from "@/lib/api-core/kivo/http-ui.js";
import {
  buildCurlCommandFromRequest,
  codegenRequest,
  fromCurlRequest,
  generateCodeSnippetFromRequest,
  parseCurlRequest,
  toKivoRequestView,
} from "@/lib/api-core/kivo/adapter";
import {
  normalizeAuthState,
  REQUEST_MODES,
  resolveTemplateVariables,
} from "@/lib/api-core/kivo/kivo-shims.js";
import type { RequestDef } from "@/lib/api-core/types";

function makeRequest(overrides: Partial<RequestDef> = {}): RequestDef {
  return {
    id: "req-1",
    name: "Create item",
    method: "POST",
    url: "https://api.example.com/items",
    params: [
      { key: "page", value: "2", enabled: true },
      { key: "ignored", value: "yes", enabled: false },
    ],
    headers: [
      { key: "Accept", value: "application/json", enabled: true },
      { key: "X-Disabled", value: "off", enabled: false },
    ],
    body: {
      kind: "json",
      text: '{"name":"widget"}',
      rows: [],
      filePaths: {},
      rawContentType: "",
    },
    auth: {
      kind: "none",
      token: "",
      username: "",
      password: "",
      apiKeyName: "",
      apiKeyValue: "",
    },
    variables: [],
    timeoutMs: null,
    followRedirects: null,
    ...overrides,
  };
}

describe("kivo-shims", () => {
  it("exposes Kivo request modes", () => {
    expect(REQUEST_MODES.HTTP).toBe("http");
    expect(REQUEST_MODES.GRAPHQL).toBe("graphql");
    expect(REQUEST_MODES.SOCKET_IO).toBe("socketio");
  });

  it("normalizes auth with default type and oauth2 state", () => {
    const normalized = normalizeAuthState({ type: "bearer", token: "tok" });
    expect(normalized.type).toBe("bearer");
    expect(normalized.token).toBe("tok");
    expect(normalized.oauth2.extraTokenParams).toEqual([]);
    expect(normalizeAuthState(null).type).toBe("none");
  });

  it("resolves template variables case-insensitively and empties unknown ones", () => {
    expect(resolveTemplateVariables("{{Host}}/v1/{{Missing}}", { HOST: "api.test" })).toBe(
      "api.test/v1/"
    );
    expect(resolveTemplateVariables("{{Missing}}", {}, { preserveUnknown: true })).toBe(
      "{{Missing}}"
    );
  });
});

describe("parseCurlRequest", () => {
  it("parses -X, -H, -d and query splitting", () => {
    const request = parseCurlRequest(
      `curl -X PATCH 'https://api.example.com/items?a=1&b=two' ` +
        `-H 'Content-Type: application/json' -d '{"name":"new"}'`
    );
    expect(request).not.toBeNull();
    expect(request!.method).toBe("PATCH");
    expect(request!.url).toBe("https://api.example.com/items");
    expect(request!.params).toEqual([
      { key: "a", value: "1", enabled: true },
      { key: "b", value: "two", enabled: true },
    ]);
    expect(request!.headers).toEqual([
      { key: "Content-Type", value: "application/json", enabled: true },
    ]);
    expect(request!.body.kind).toBe("json");
    expect(request!.body.text).toBe('{"name":"new"}');
    expect(request!.auth.kind).toBe("none");
    expect(request!.variables).toEqual([]);
    expect(request!.timeoutMs).toBeNull();
    expect(request!.followRedirects).toBeNull();
  });

  it("supports --request, --header, --data-urlencode, --data-raw and --url", () => {
    const request = parseCurlRequest(
      `curl --request PUT --url 'https://api.example.com/items' ` +
        `--header 'Accept: application/json' --data-urlencode 'name=hello world'`
    );
    expect(request).not.toBeNull();
    expect(request!.method).toBe("PUT");
    expect(request!.url).toBe("https://api.example.com/items");
    expect(request!.headers[0]).toEqual({
      key: "Accept",
      value: "application/json",
      enabled: true,
    });
    expect(request!.body.kind).toBe("raw");
    expect(request!.body.text).toBe("name=hello world");
  });

  it("infers body type from content type and promotes GET to POST with body", () => {
    const form = parseCurlRequest(
      `curl 'https://api.example.com/login' -H 'Content-Type: application/x-www-form-urlencoded' -d 'user=ada'`
    );
    expect(form!.method).toBe("POST");
    expect(form!.body.kind).toBe("form");
    expect(form!.body.rows).toEqual([{ key: "user", value: "ada", enabled: true }]);

    const multipart = parseCurlRequest(
      `curl 'https://api.example.com/upload' -H 'Content-Type: multipart/form-data' -d 'field=value'`
    );
    expect(multipart!.body.kind).toBe("multipart");

    const plain = parseCurlRequest(`curl 'https://api.example.com/notes' --data-raw 'hello world'`);
    expect(plain!.method).toBe("POST");
    expect(plain!.body.kind).toBe("raw");
    expect(plain!.body.text).toBe("hello world");
    expect(plain!.body.rawContentType).toBe("text/plain");
  });

  it("keeps GET without a body and returns null for empty or unparseable input", () => {
    const get = parseCurlRequest(`curl 'https://api.example.com/items'`);
    expect(get!.method).toBe("GET");
    expect(get!.body.kind).toBe("raw");
    expect(parseCurlRequest("")).toBeNull();
    expect(parseCurlRequest("   \n  ")).toBeNull();
    expect(parseCurlRequest("just some text")).toBeNull();
  });

  it("passes the parsed name through when supplied to fromCurlRequest", () => {
    const parsed = parseCurlCommand(`curl 'https://api.example.com/health'`);
    expect(parsed).not.toBeNull();
    const request = fromCurlRequest(parsed!, "Health check");
    expect(request.name).toBe("Health check");
    expect(request.id).toMatch(/^[0-9a-f-]{36}$/i);
  });
});

describe("toKivoRequestView", () => {
  it("maps params, headers, body and auth into the Kivo export shape", () => {
    const request = makeRequest({
      auth: {
        kind: "apiKey",
        token: "",
        username: "",
        password: "",
        apiKeyName: "X-API-Key",
        apiKeyValue: "secret",
      },
    });
    const view = toKivoRequestView(request);
    expect(view.method).toBe("POST");
    expect(view.queryParams).toEqual([{ key: "page", value: "2", enabled: true }]);
    expect(view.headers).toEqual([{ key: "Accept", value: "application/json", enabled: true }]);
    expect(view.bodyType).toBe("json");
    expect(view.body).toBe('{"name":"widget"}');
    expect(view.auth).toEqual({
      type: "apikey",
      token: "",
      username: "",
      password: "",
      apiKeyIn: "header",
      apiKeyName: "X-API-Key",
      apiKeyValue: "secret",
    });
  });

  it("maps bearer auth and form/multipart/raw bodies", () => {
    const bearer = toKivoRequestView(
      makeRequest({
        auth: {
          kind: "bearer",
          token: "tok",
          username: "",
          password: "",
          apiKeyName: "",
          apiKeyValue: "",
        },
      })
    );
    expect(bearer.auth.type).toBe("bearer");
    expect(bearer.auth.token).toBe("tok");

    const form = makeRequest();
    form.body = {
      kind: "form",
      text: "",
      rows: [
        { key: "a", value: "1", enabled: true },
        { key: "b", value: "2", enabled: false },
      ],
      filePaths: {},
      rawContentType: "",
    };
    expect(toKivoRequestView(form).bodyType).toBe("form-urlencoded");
    expect(toKivoRequestView(form).bodyRows).toEqual([
      { key: "a", value: "1", enabled: true, fieldType: "text" },
    ]);

    form.body = {
      kind: "multipart",
      text: "",
      rows: [{ key: "file", value: "x", enabled: true }],
      filePaths: { file: "/tmp/x" },
      rawContentType: "",
    };
    expect(toKivoRequestView(form).bodyType).toBe("form-data");

    form.body = {
      kind: "raw",
      text: "plain text",
      rows: [],
      filePaths: {},
      rawContentType: "text/csv",
    };
    const rawView = toKivoRequestView(form);
    expect(rawView.bodyType).toBe("text");
    expect(rawView.body).toBe("plain text");
    expect(rawView.headers).toContainEqual({
      key: "Content-Type",
      value: "text/csv",
      enabled: true,
    });
  });

  it("supports environment variables through codegenRequest", () => {
    const request = makeRequest({ url: "https://{{host}}/items" });
    const view = codegenRequest(request, { host: "api.example.com" });
    expect(view).toMatchObject({
      url: "https://{{host}}/items",
      envVars: { merged: { host: "api.example.com" } },
    });
  });
});

describe("buildCurlCommand round-trip", () => {
  it("reproduces method, url, headers and body from a RequestDef", () => {
    const request = makeRequest();
    const curl = buildCurlCommandFromRequest(request);
    expect(curl).toContain("--request POST");
    expect(curl).toContain("--url 'https://api.example.com/items?page=2'");
    expect(curl).toContain("--header 'Accept: application/json'");
    expect(curl).toContain("--header 'Content-Type: application/json'");
    expect(curl).not.toContain("X-Disabled");

    const roundTrip = parseCurlRequest(curl);
    expect(roundTrip).not.toBeNull();
    expect(roundTrip!.method).toBe("POST");
    expect(roundTrip!.url).toBe("https://api.example.com/items");
    expect(roundTrip!.params).toEqual([{ key: "page", value: "2", enabled: true }]);
    expect(roundTrip!.headers).toEqual(
      expect.arrayContaining([
        { key: "Accept", value: "application/json", enabled: true },
        { key: "Content-Type", value: "application/json", enabled: true },
      ])
    );
    expect(roundTrip!.body.kind).toBe("json");
    expect(roundTrip!.body.text).toBe('{"name":"widget"}');
  });

  it("agrees with buildCurlCommand on the plain request view", () => {
    const request = makeRequest();
    expect(buildCurlCommandFromRequest(request)).toBe(buildCurlCommand(toKivoRequestView(request)));
  });
});

describe("12-language code generation", () => {
  it("offers exactly the 12 Kivo languages", () => {
    expect(codegenLanguageOptions.map((option) => option.value)).toEqual([
      "shell",
      "javascript",
      "nodejs",
      "python",
      "powershell",
      "go",
      "java",
      "csharp",
      "php",
      "ruby",
      "swift",
      "c",
    ]);
  });

  it("generates a non-empty snippet for every language", () => {
    const request = makeRequest();
    for (const { value } of codegenLanguageOptions) {
      const snippet = generateCodeSnippetFromRequest(request, value);
      expect(snippet.trim().length, value).toBeGreaterThan(0);
      expect(snippet, value).toContain("https://api.example.com/items?page=2");
    }
  });

  it("matches buildCurlCommand for shell and emits fetch for javascript/nodejs", () => {
    const request = makeRequest();
    const curl = buildCurlCommandFromRequest(request);
    expect(generateCodeSnippetFromRequest(request, "shell")).toBe(curl);
    expect(generateCodeSnippet(toKivoRequestView(request), "shell")).toBe(curl);
    expect(generateCodeSnippetFromRequest(request, "javascript")).toContain("fetch(");
    expect(generateCodeSnippetFromRequest(request, "nodejs")).toContain("fetch(");
  });

  it("covers every language option through both generateCodeSnippet and the request adapter", () => {
    const request = makeRequest();
    const envVars = { host: "api.example.com" };
    const context = { envVars: { merged: envVars } };
    const view = codegenRequest(request, envVars);
    for (const { value } of codegenLanguageOptions) {
      expect(generateCodeSnippet(view, value, context).trim().length, value).toBeGreaterThan(0);
      expect(generateCodeSnippetFromRequest(request, value, envVars), value).toBe(
        generateCodeSnippet(view, value, context)
      );
    }
  });
});
