import { expect, it } from "vitest";
import { buildSpaceOpenApi } from "./space-openapi.js";

const tool = (name: string, inputSchema: Record<string, unknown>): any => ({ name, server: name.split(".")[0], tool: name.split(".")[1], inputSchema, effect: "write" });

it("gives each tool a path and moves its definitions to components", () => {
  const doc: any = buildSpaceOpenApi([
    tool("pets.add", {
      type: "object",
      required: ["body"],
      properties: { body: { $ref: "#/$defs/Pet" } },
      $defs: { Pet: { type: "object", properties: { parent: { $ref: "#/$defs/Pet" } } } },
    }),
    tool("pets.a-b", { type: "object" }),
    tool("pets.a_b", { type: "object" }),
  ]);
  const add = doc.paths["/tools/pets.add:invoke"].post;
  expect(add.requestBody.required).toBe(true);
  expect(add.requestBody.content["application/json"].schema.properties.body).toEqual({ $ref: "#/components/schemas/pets_add.Pet" });
  expect(doc.components.schemas["pets_add.Pet"].properties.parent).toEqual({ $ref: "#/components/schemas/pets_add.Pet" });
  expect(JSON.stringify(doc)).not.toContain("$defs");
  const ids = Object.values(doc.paths).map((p: any) => p.post.operationId);
  expect(new Set(ids).size).toBe(3);
});
