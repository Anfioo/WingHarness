import { describe, expect, it } from "vitest";
import { parseOpenApiDocument } from "./openapi";
import { schemaExample, schemaFields } from "./schema-view";

const SPEC = {
  openapi: "3.0.3",
  info: { title: "Pets", version: "1.0" },
  paths: {
    "/pets": {
      get: {
        responses: {
          "200": {
            description: "OK",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/Pet" },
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
        required: ["id", "name"],
        properties: {
          id: { type: "integer" },
          name: { type: "string", example: "Rex" },
          owner: { $ref: "#/components/schemas/Owner" },
        },
      },
      Owner: {
        type: "object",
        properties: {
          email: { type: "string", format: "email" },
        },
      },
    },
  },
};

describe("OpenAPI response examples and data models", () => {
  it("extracts documented success and failure examples", () => {
    const result = parseOpenApiDocument(JSON.stringify(SPEC));
    const request = result.collections[0]!.children[0]!.requests[0]!;
    expect(request.responses).toHaveLength(2);
    const ok = request.responses!.find((item) => item.status === "200");
    const missing = request.responses!.find((item) => item.status === "404");
    expect(ok?.examples[0]?.success).toBe(true);
    expect(JSON.parse(ok!.examples[0]!.body)).toEqual({
      id: 0,
      name: "Rex",
      owner: { email: "user@example.com" },
    });
    expect(missing?.examples[0]?.success).toBe(false);
    expect(JSON.parse(missing!.examples[0]!.body)).toEqual({ error: "missing" });
  });

  it("extracts named schemas with resolved fields and examples", () => {
    const result = parseOpenApiDocument(JSON.stringify(SPEC));
    expect(result.schemas?.map((item) => item.name)).toEqual(["Pet", "Owner"]);
    const pet = result.schemas![0]!;
    expect(schemaFields(pet, result.schemas!)).toEqual([
      { name: "id", type: "integer", required: true, description: "" },
      { name: "name", type: "string", required: true, description: "" },
      { name: "owner", type: "Owner", required: false, description: "" },
    ]);
    expect(JSON.parse(schemaExample(pet, result.schemas!))).toEqual({
      id: 0,
      name: "Rex",
      owner: { email: "user@example.com" },
    });
  });
});
