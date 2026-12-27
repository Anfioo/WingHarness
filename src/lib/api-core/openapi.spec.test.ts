import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { convertOpenApiSpec, parseOpenApiDocument } from "./openapi";
import {
  exampleBodyFromSchema,
  findResponse,
  removeExample,
  removeResponse,
  upsertExample,
  upsertResponse,
  validateResponse,
} from "./response-definition";
import { generateModelCode } from "./schema-codegen";
import { schemaExample, schemaFields } from "./schema-view";
import type { ApiResponse, ApiSchema } from "./types";

const SPEC = {
  openapi: "3.0.3",
  info: { title: "Pets", version: "1.0" },
  paths: {
    "/pets": {
      get: {
        responses: {
          "200": {
            description: "OK",
            "x-apifox-name": "Found",
            headers: {
              "X-Rate-Limit": {
                description: "Requests per hour",
                schema: { type: "integer" },
                example: 60,
              },
            },
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/Pet" },
                examples: {
                  first: { summary: "First pet", value: { id: 1, name: "Rex" } },
                  second: { summary: "Second pet", value: { id: 2, name: "Luna" } },
                },
              },
            },
          },
          "404": {
            description: "Not found",
            content: {
              "application/json": {
                example: { error: "missing" },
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
        description: "A pet in the store",
        required: ["id", "name"],
        properties: {
          id: { type: "integer", format: "int64", description: "Unique id", example: 7 },
          name: { type: "string", description: "Pet name", example: "Rex" },
          owner: { $ref: "#/components/schemas/Owner" },
        },
      },
      Owner: {
        type: "object",
        properties: {
          email: { type: "string", format: "email", enum: ["user@example.com"] },
        },
      },
      Node: {
        type: "object",
        properties: {
          child: { $ref: "#/components/schemas/Node" },
        },
      },
      Base: {
        type: "object",
        required: ["id"],
        properties: { id: { type: "integer" } },
      },
      Extended: {
        allOf: [
          { $ref: "#/components/schemas/Base" },
          { type: "object", properties: { label: { type: "string", example: "tag" } } },
        ],
      },
    },
  },
};

const SWAGGER = {
  swagger: "2.0",
  info: { title: "Legacy", version: "1.0" },
  host: "api.example.com",
  basePath: "/v1",
  produces: ["application/json"],
  paths: {
    "/items": {
      get: {
        responses: {
          "200": {
            description: "OK",
            schema: { type: "object", properties: { id: { type: "integer" } } },
            examples: {
              "application/json": { id: 10 },
            },
          },
        },
      },
    },
  },
  definitions: {
    Item: {
      type: "object",
      required: ["id"],
      properties: { id: { type: "integer", format: "int32", description: "Item id" } },
    },
  },
};

const ACCEPTANCE_SAMPLE = "C:/Users/Anfioo/Desktop/商店 API.openapi.json";

describe("OpenAPI structured responses and data models", () => {
  it("extracts structured 200 and 404 responses with named examples and headers", () => {
    const result = parseOpenApiDocument(JSON.stringify(SPEC));
    const request = result.collections[0]!.children[0]!.requests[0]!;
    expect(request.responses).toHaveLength(2);

    const ok = findResponse(request.responses!, "200");
    expect(ok?.name).toBe("Found");
    expect(ok?.description).toBe("OK");
    expect(ok?.contentType).toBe("application/json");
    expect(ok?.schema).toEqual({ $ref: "#/components/schemas/Pet" });
    expect(ok?.headers).toEqual([{ key: "X-Rate-Limit", value: "60", enabled: true }]);
    expect(ok?.examples.map((item) => item.name)).toEqual(["First pet", "Second pet"]);
    expect(ok?.examples[0]?.success).toBe(true);
    expect(JSON.parse(ok!.examples[0]!.body)).toEqual({ id: 1, name: "Rex" });
    expect(JSON.parse(ok!.examples[1]!.body)).toEqual({ id: 2, name: "Luna" });

    const missing = findResponse(request.responses!, "404");
    expect(missing?.examples[0]?.success).toBe(false);
    expect(JSON.parse(missing!.examples[0]!.body)).toEqual({ error: "missing" });
    expect(exampleBodyFromSchema(ok!, result.schemas!)).not.toBe("");
  });

  it("supports Swagger 2 responses and definitions", () => {
    const result = convertOpenApiSpec(SWAGGER);
    const request = result.collections[0]!.children[0]!.requests[0]!;
    expect(request.responses).toHaveLength(1);
    expect(request.responses![0]!.contentType).toBe("application/json");
    expect(JSON.parse(request.responses![0]!.examples[0]!.body)).toEqual({ id: 10 });
    expect(result.schemas?.map((item) => item.name)).toEqual(["Item"]);
  });

  it("preserves full schema metadata and expands allOf", () => {
    const result = convertOpenApiSpec(SPEC);
    const pet = result.schemas!.find((item) => item.name === "Pet")!;
    expect(schemaFields(pet, result.schemas!)).toEqual([
      {
        name: "id",
        type: "integer",
        required: true,
        format: "int64",
        description: "Unique id",
        enum: [],
        example: 7,
      },
      {
        name: "name",
        type: "string",
        required: true,
        format: "",
        description: "Pet name",
        enum: [],
        example: "Rex",
      },
      {
        name: "owner",
        type: "Owner",
        required: false,
        format: "",
        description: "",
        enum: [],
        example: undefined,
      },
    ]);
    expect(JSON.parse(schemaExample(pet, result.schemas!))).toEqual({
      id: 7,
      name: "Rex",
      owner: { email: "user@example.com" },
    });
    const extended = result.schemas!.find((item) => item.name === "Extended")!;
    expect(schemaFields(extended, result.schemas!).map((field) => field.name)).toEqual([
      "id",
      "label",
    ]);
    expect(() =>
      schemaExample(
        result.schemas!.find((item) => item.name === "Node")!,
        result.schemas!
      )
    ).not.toThrow();
  });

  it("imports the desktop acceptance sample with complete models and responses", () => {
    if (!fs.existsSync(ACCEPTANCE_SAMPLE)) return;
    const result = parseOpenApiDocument(fs.readFileSync(ACCEPTANCE_SAMPLE, "utf8"));
    expect(result.schemas?.map((item) => item.name)).toEqual([
      "Pet",
      "User",
      "OrderPayment",
      "Category",
      "Links-Order",
      "Order",
      "ApiResponse",
      "Tag",
    ]);
    const requests = result.collections[0]!.children.flatMap((folder) => folder.requests);
    expect(requests.length).toBeGreaterThanOrEqual(21);
    for (const request of requests) {
      expect(request.responses && request.responses.length > 0).toBe(true);
    }
    const payment = requests.find((item) => item.url.includes("/orders/{{orderId}}/payment"));
    const paymentOk = payment?.responses?.find((item) => item.status === "200");
    expect(paymentOk?.examples.map((item) => item.name)).toEqual([
      "Card Payment",
      "Bank Account Payment",
    ]);
    const login = requests.find((item) => item.url.endsWith("/login"));
    expect(login?.responses?.[0]?.headers.map((item) => item.key).sort()).toEqual([
      "X-Expires-After",
      "X-Rate-Limit",
    ]);
    const pet = result.schemas!.find((item) => item.name === "Pet")!;
    expect(
      schemaFields(pet, result.schemas!).find((field) => field.name === "status")?.enum
    ).toEqual(["available", "pending", "sold"]);
  });
});

describe("response definition helpers", () => {
  const responses: ApiResponse[] = [
    {
      status: "200",
      name: "OK",
      description: "Success",
      contentType: "application/json",
      schema: {},
      headers: [],
      examples: [
        {
          name: "default",
          status: "200",
          description: "",
          success: true,
          body: "{}",
          contentType: "application/json",
        },
      ],
    },
  ];

  it("upserts and removes responses and named examples immutably", () => {
    const added = upsertResponse(responses, { ...responses[0]!, status: "404", name: "Not found" });
    expect(added.map((item) => item.status)).toEqual(["200", "404"]);
    expect(responses.map((item) => item.status)).toEqual(["200"]);

    const withExamples = upsertExample(added, "200", {
      name: "alt",
      status: "200",
      description: "",
      success: true,
      body: '{"ok":true}',
      contentType: "application/json",
    });
    expect(findResponse(withExamples, "200")?.examples.map((item) => item.name)).toEqual([
      "default",
      "alt",
    ]);
    expect(removeExample(withExamples, "200", "alt")).toEqual(added);
    expect(removeResponse(added, "404").map((item) => item.status)).toEqual(["200"]);
  });
});

describe("minimal response validation", () => {
  const models: ApiSchema[] = [
    {
      name: "Pet",
      schema: {
        type: "object",
        required: ["id", "name", "status"],
        properties: {
          id: { type: "integer" },
          name: { type: "string" },
          status: { type: "string", enum: ["available", "sold"] },
          owner: { $ref: "#/components/schemas/Owner" },
        },
      },
    },
    {
      name: "Owner",
      schema: { type: "object", required: ["email"], properties: { email: { type: "string" } } },
    },
    {
      name: "Node",
      schema: { type: "object", properties: { child: { $ref: "#/components/schemas/Node" } } },
    },
  ];

  it("passes a valid body and resolves $ref models", () => {
    const result = validateResponse(
      { $ref: "#/components/schemas/Pet" },
      JSON.stringify({ id: 1, name: "Rex", status: "available", owner: { email: "a@b.com" } }),
      models
    );
    expect(result).toEqual({ ok: true, errors: [] });
  });

  it("accepts a bare model-name $ref and array items", () => {
    const result = validateResponse(
      { $ref: "Pet" },
      JSON.stringify({ id: 1, name: "Rex", status: "sold" }),
      models
    );
    expect(result).toEqual({ ok: true, errors: [] });

    const arrayResult = validateResponse(
      { type: "array", items: { $ref: "Owner" } },
      JSON.stringify([{ email: "a@b.com" }, {}]),
      models
    );
    expect(arrayResult.errors.map((item) => item.path)).toEqual(["$[1].email"]);
    expect(
      exampleBodyFromSchema(
        {
          status: "200",
          name: "",
          description: "",
          contentType: "application/json",
          schema: { $ref: "Pet" },
          headers: [],
          examples: [],
        },
        models
      )
    ).toContain('"status": "available"');
  });

  it("reports field paths for missing required fields, type mismatches and enum errors", () => {
    const result = validateResponse(
      { $ref: "#/components/schemas/Pet" },
      JSON.stringify({ id: "1", status: "pending", owner: {} }),
      models
    );
    expect(result.ok).toBe(false);
    expect(result.errors.map((item) => item.path)).toEqual([
      "$.name",
      "$.id",
      "$.status",
      "$.owner.email",
    ]);
  });

  it("reports invalid JSON and guards $ref cycles", () => {
    expect(validateResponse({}, "{bad json", models).ok).toBe(false);
    expect(validateResponse({}, "null", models)).toEqual({ ok: true, errors: [] });
    expect(validateResponse({ $ref: "#/components/schemas/Node" }, '{"child":{}}', models)).toEqual(
      {
        ok: true,
        errors: [],
      }
    );
  });
});

describe("model code generation", () => {
  const models: ApiSchema[] = [
    {
      name: "Pet",
      schema: {
        type: "object",
        description: "A pet",
        required: ["id", "name"],
        properties: {
          id: { type: "integer", format: "int64" },
          name: { type: "string" },
          status: { type: "string", enum: ["available", "sold"] },
          tags: { type: "array", items: { type: "string" } },
          owner: { $ref: "#/components/schemas/Owner" },
        },
      },
    },
    {
      name: "Owner",
      schema: { type: "object", properties: { email: { type: "string", format: "email" } } },
    },
  ];

  it("generates TypeScript, Go, Java and Python declarations", () => {
    const ts = generateModelCode(models, "typescript");
    expect(ts).toContain("export interface Pet {");
    expect(ts).toContain('"id": number;');
    expect(ts).toContain('"name": string;');
    expect(ts).toContain('"status"?: "available" | "sold";');
    expect(ts).toContain('"tags"?: string[];');
    expect(ts).toContain('"owner"?: Owner;');
    expect(ts).toContain("export interface Owner {");

    const go = generateModelCode(models, "go");
    expect(go).toContain("type Pet struct {");
    expect(go).toContain('Id int64 `json:"id"`');
    expect(go).toContain('Tags []string `json:"tags"`');

    const java = generateModelCode(models, "java");
    expect(java).toContain("public class Pet {");
    expect(java).toContain("private Long id;");
    expect(java).toContain("private List<String> tags;");
    expect(java).toContain("public Long getId() { return id; }");

    const python = generateModelCode(models, "python");
    expect(python).toContain("from typing import Any");
    expect(python).toContain("class Pet:");
    expect(python).toContain("id: int");
    expect(python).toContain("tags: list[str]");
    expect(python).toContain("owner: Owner");
  });
});
