import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { convertOpenApiSpec, parseOpenApiDocument } from "./openapi";
import {
  exampleBodyFromSchema,
  exampleForResponse,
  findResponse,
  removeExample,
  removeResponse,
  responseForStatus,
  upsertExample,
  upsertResponse,
  validateResponse,
} from "./response-definition";
import { generateModelCode } from "./schema-codegen";
import { indexModels, refName, resolveRef, schemaExample, schemaFields } from "./schema-view";
import type { ApiResponse, ApiSchema, CollectionNode, ImportResult } from "./types";

const ACCEPTANCE_SAMPLE = "C:/Users/Anfioo/Desktop/商店 API.openapi.json";

/** Every request anywhere in the imported collection forest. */
function collectRequests(nodes: CollectionNode[]): ImportResult["collections"][number]["requests"] {
  return nodes.flatMap((node) => [...node.requests, ...collectRequests(node.children)]);
}

const LINKED_SPEC = {
  openapi: "3.0.1",
  info: { title: "Store", version: "1.0" },
  paths: {
    "/pets/{id}": {
      get: {
        responses: {
          "200": {
            description: "Found",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/Pet" },
                example: {
                  id: 1,
                  name: "Luna",
                  status: "available",
                  owner: { email: "user@example.com" },
                },
              },
            },
          },
          default: {
            description: "Unexpected error",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/StoreError" },
                example: { code: "E500", message: "boom" },
              },
            },
          },
        },
      },
    },
  },
  components: {
    schemas: {
      Pet: {
        type: "object",
        required: ["id", "name", "status"],
        properties: {
          id: { type: "integer", format: "int64" },
          name: { type: "string" },
          status: { type: "string", enum: ["available", "pending", "sold"] },
          tags: { type: "array", items: { type: "string" } },
          owner: { $ref: "#/components/schemas/Owner" },
        },
      },
      Owner: {
        type: "object",
        required: ["email"],
        properties: {
          email: { type: "string", format: "email" },
        },
      },
      StoreError: {
        type: "object",
        required: ["code", "message"],
        properties: {
          code: { type: "string" },
          message: { type: "string" },
        },
      },
    },
  },
};

describe("re-import sample: models, responses and validation stay linked", () => {
  it("imports the desktop sample with 8 models and 21 structured operations", () => {
    if (!fs.existsSync(ACCEPTANCE_SAMPLE)) return;
    const result = parseOpenApiDocument(fs.readFileSync(ACCEPTANCE_SAMPLE, "utf8"));
    const models = result.schemas ?? [];
    expect(models.map((model) => model.name)).toEqual([
      "Pet",
      "User",
      "OrderPayment",
      "Category",
      "Links-Order",
      "Order",
      "ApiResponse",
      "Tag",
    ]);

    const requests = collectRequests(result.collections);
    expect(requests).toHaveLength(21);
    for (const request of requests) {
      expect(request.responses && request.responses.length > 0).toBe(true);
      for (const response of request.responses ?? []) {
        expect(response.status).not.toBe("");
        expect(response.examples.length).toBeGreaterThan(0);
        for (const example of response.examples) {
          expect(example.status).toBe(response.status);
          expect(example.success).toBe(/^2\d\d$/.test(response.status));
          if (example.body !== "") expect(example.contentType).not.toBe("");
        }
      }
    }
  });

  it("validates the sample's Pet example against the referenced model", () => {
    if (!fs.existsSync(ACCEPTANCE_SAMPLE)) return;
    const result = parseOpenApiDocument(fs.readFileSync(ACCEPTANCE_SAMPLE, "utf8"));
    const models = result.schemas ?? [];
    const requests = collectRequests(result.collections);
    const getPet = requests.find((request) => request.url.endsWith("/pets/{{id}}"));
    expect(getPet?.method).toBe("GET");
    const ok = findResponse(getPet?.responses ?? [], "200");
    expect(ok?.schema).toEqual({ $ref: "#/components/schemas/Pet" });
    expect(refName(String(ok?.schema.$ref))).toBe("Pet");

    const exampleBody = ok?.examples[0]?.body ?? "";
    expect(exampleBody).not.toBe("");
    expect(validateResponse(ok?.schema ?? {}, exampleBody, models)).toEqual({
      ok: true,
      errors: [],
    });

    const invalidStatus = JSON.parse(exampleBody) as Record<string, unknown>;
    invalidStatus.status = "lost";
    const enumResult = validateResponse(ok?.schema ?? {}, JSON.stringify(invalidStatus), models);
    expect(enumResult.ok).toBe(false);
    expect(enumResult.errors.map((issue) => issue.path)).toEqual(["$.status"]);
    expect(enumResult.errors[0]?.message).toContain("Value must be one of");

    const invalidId = JSON.parse(exampleBody) as Record<string, unknown>;
    invalidId.id = "100";
    const typeResult = validateResponse(ok?.schema ?? {}, JSON.stringify(invalidId), models);
    expect(typeResult.ok).toBe(false);
    expect(typeResult.errors.map((issue) => issue.path)).toEqual(["$.id"]);
    expect(typeResult.errors[0]?.message).toBe("Expected integer, got string");
  });

  it("generates a valid example from a referenced model and code from the same models", () => {
    if (!fs.existsSync(ACCEPTANCE_SAMPLE)) return;
    const result = parseOpenApiDocument(fs.readFileSync(ACCEPTANCE_SAMPLE, "utf8"));
    const models = result.schemas ?? [];
    const requests = collectRequests(result.collections);
    const createPet = requests.find(
      (request) => request.method === "POST" && request.url.endsWith("/pets")
    );
    const ok = findResponse(createPet?.responses ?? [], "200");
    expect(ok).toBeDefined();
    const generated = exampleBodyFromSchema(ok!, models);
    expect(generated).not.toBe("");
    expect(validateResponse(ok!.schema, generated, models)).toEqual({ ok: true, errors: [] });

    const pet = models.find((model) => model.name === "Pet")!;
    expect(schemaFields(pet, models).map((field) => field.name)).toEqual([
      "id",
      "category",
      "name",
      "photoUrls",
      "tags",
      "status",
    ]);
    const code = generateModelCode([pet], "typescript");
    expect(code).toContain("export interface Pet {");
    expect(code).toContain('"photoUrls"?: string[]');
    expect(JSON.parse(schemaExample(pet, models))).toMatchObject({ name: "doggie" });
  });
});

describe("structured response and validation linkage", () => {
  const result = convertOpenApiSpec(LINKED_SPEC);
  const models = result.schemas ?? [];
  const modelsByName = indexModels(models);
  const request = collectRequests(result.collections)[0]!;
  const ok = findResponse(request.responses ?? [], "200")!;

  it("links an imported response example to the workspace model", () => {
    expect(ok.schema).toEqual({ $ref: "#/components/schemas/Pet" });
    expect(refName(String(ok.schema.$ref))).toBe("Pet");
    expect(resolveRef(String(ok.schema.$ref), modelsByName)?.type).toBe("object");

    const body = ok.examples[0]?.body ?? "";
    expect(validateResponse(ok.schema, body, models)).toEqual({ ok: true, errors: [] });

    // A schema-generated body (no examples declared) satisfies the same model.
    const generated = exampleBodyFromSchema({ ...ok, examples: [] }, models);
    expect(validateResponse(ok.schema, generated, models)).toEqual({ ok: true, errors: [] });
  });

  it("supports adding failure responses and named examples", () => {
    const failure: ApiResponse = {
      status: "400",
      name: "Bad request",
      description: "Invalid payload",
      contentType: "application/json",
      schema: { $ref: "StoreError" },
      headers: [{ key: "X-Error", value: "bad-request", enabled: true }],
      examples: [],
    };
    const withFailure = upsertResponse(request.responses ?? [], failure);
    expect(withFailure.map((item) => item.status)).toEqual(["200", "default", "400"]);

    const withExample = upsertExample(withFailure, "400", {
      name: "invalid",
      status: "400",
      description: "Invalid payload example",
      success: false,
      body: JSON.stringify({ code: "E400", message: "name is required" }),
      contentType: "application/json",
    });
    const badRequest = responseForStatus(withExample, "400");
    expect(badRequest?.name).toBe("Bad request");
    const picked = exampleForResponse(badRequest, "invalid");
    expect(picked?.name).toBe("invalid");
    expect(validateResponse(badRequest!.schema, picked?.body ?? "", models)).toEqual({
      ok: true,
      errors: [],
    });

    // A status without a definition falls back to the "default" response.
    const unexpected = responseForStatus(withExample, "503");
    expect(unexpected?.status).toBe("default");
    expect(validateResponse(unexpected!.schema, '{"code":"E503"}', models).errors).toEqual([
      { path: "$.message", message: "Required field is missing" },
    ]);

    // Removing the named example and the response leaves the imported data intact.
    expect(findResponse(removeExample(withExample, "400", "invalid"), "400")?.examples).toEqual([]);
    expect(removeResponse(withExample, "400").map((item) => item.status)).toEqual([
      "200",
      "default",
    ]);
    expect(request.responses?.map((item) => item.status)).toEqual(["200", "default"]);
  });

  it("reports field paths for missing, wrong-type and enum mismatches", () => {
    const missing = validateResponse(
      ok.schema,
      JSON.stringify({ id: 1, status: "available" }),
      models
    );
    expect(missing.errors).toEqual([{ path: "$.name", message: "Required field is missing" }]);

    const nested = validateResponse(
      ok.schema,
      JSON.stringify({ id: 1.5, name: "Luna", status: "sold", owner: {} }),
      models
    );
    expect(nested.errors).toEqual([
      { path: "$.id", message: "Expected integer, got number" },
      { path: "$.owner.email", message: "Required field is missing" },
    ]);

    const enumError = validateResponse(
      ok.schema,
      JSON.stringify({ id: 1, name: "Luna", status: "lost" }),
      models
    );
    expect(enumError.errors).toEqual([
      {
        path: "$.status",
        message: 'Value must be one of "available", "pending", "sold"',
      },
    ]);

    const arrayItems = validateResponse(
      { type: "array", items: { $ref: "Owner" } },
      JSON.stringify([{ email: "user@example.com" }, {}]),
      models
    );
    expect(arrayItems.errors).toEqual([
      { path: "$[1].email", message: "Required field is missing" },
    ]);
  });

  it("handles invalid JSON, allOf merges and empty schemas", () => {
    expect(validateResponse(ok.schema, "{not json", models)).toMatchObject({
      ok: false,
      errors: [{ path: "$" }],
    });
    expect(validateResponse(ok.schema, "{not json", models).errors[0]?.message).toMatch(
      /^Invalid JSON body: /
    );

    const allOfModels: ApiSchema[] = [
      ...models,
      {
        name: "ExtendedPet",
        schema: {
          allOf: [
            { $ref: "#/components/schemas/Pet" },
            {
              type: "object",
              required: ["label"],
              properties: { label: { type: "string" } },
            },
          ],
        },
      },
    ];
    const allOfSchema = { $ref: "ExtendedPet" };
    expect(
      validateResponse(
        allOfSchema,
        JSON.stringify({ id: 1, name: "Luna", status: "available", label: "tag" }),
        allOfModels
      )
    ).toEqual({ ok: true, errors: [] });
    const allOfErrors = validateResponse(
      allOfSchema,
      JSON.stringify({ id: 1, status: "available" }),
      allOfModels
    );
    expect(allOfErrors.errors).toEqual([
      { path: "$.name", message: "Required field is missing" },
      { path: "$.label", message: "Required field is missing" },
    ]);

    expect(validateResponse({}, JSON.stringify({ anything: [1, true] }), models)).toEqual({
      ok: true,
      errors: [],
    });
  });

  it("keeps edited models usable for code generation", () => {
    const pet = models.find((model) => model.name === "Pet")!;
    const edited: ApiSchema = {
      ...pet,
      schema: {
        ...pet.schema,
        properties: {
          ...(pet.schema.properties as Record<string, unknown>),
          nickname: { type: "string", format: "string" },
        },
      },
    };
    const updatedModels = models.map((model) => (model.name === "Pet" ? edited : model));
    expect(schemaFields(edited, updatedModels).map((field) => field.name)).toContain("nickname");
    expect(generateModelCode([edited], "typescript")).toContain('"nickname"?: string;');
    expect(generateModelCode([edited], "go")).toContain('Nickname string `json:"nickname"`');
  });
});
