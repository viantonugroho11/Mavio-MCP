import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildBlueprint, loadOpenApi } from "./index.js";

const doc = {
  openapi: "3.0.0",
  info: { title: "Pets", version: "2.1.0" },
  servers: [{ url: "/api/v3" }],
  paths: {
    "/pets/{petId}": {
      parameters: [{ $ref: "#/components/parameters/PetId" }],
      get: { operationId: "getPet", summary: "Get a pet" },
      put: {
        parameters: [{ name: "petId", in: "path", required: true, schema: { type: "string" } }],
        requestBody: { $ref: "#/components/requestBodies/Pet" },
      },
    },
  },
  components: {
    parameters: { PetId: { name: "petId", in: "path", required: true, schema: { type: "integer" } } },
    requestBodies: { Pet: { content: { "application/json": { schema: { $ref: "#/components/schemas/Pet" } } } } },
    schemas: {
      Pet: {
        type: "object",
        properties: { owner: { $ref: "#/components/schemas/Owner" }, parent: { $ref: "#/components/schemas/Pet" } },
      },
      Owner: { type: "object", properties: { name: { type: "string" } } },
      Unused: { type: "object" },
    },
  },
};

const tool = (bp: ReturnType<typeof buildBlueprint>, name: string) => {
  const t = bp.tools.find((x) => x.name === name);
  if (!t) throw new Error(`no tool ${name} in ${bp.tools.map((x) => x.name).join(", ")}`);
  return t.inputSchema as Record<string, any>;
};

describe("output schemas", () => {
  const withResponses = (responses: Record<string, unknown>) =>
    buildBlueprint({ ...doc, paths: { "/p": { get: { operationId: "op", responses } } } } as never, "https://x.test").tools[0]!.outputSchema;

  it("takes the first 2xx JSON schema with its definitions", () => {
    const schema = withResponses({
      default: { description: "error" },
      "201": { content: { "application/problem+json; charset=utf-8": { schema: { $ref: "#/components/schemas/Pet" } } } },
      "200": { content: { "text/plain": { schema: { type: "string" } } } },
    });
    expect(schema).toMatchObject({ $ref: "#/$defs/Pet", "x-mavio-status": "201" });
    expect(Object.keys(schema!.$defs as object).sort()).toEqual(["Owner", "Pet"]);
  });

  it("imports the tool anyway when the response is missing or broken", () => {
    expect(withResponses({ "204": {} })).toBeUndefined();
    expect(withResponses({ "200": { $ref: "#/components/responses/Gone" } })).toBeUndefined();
    expect(withResponses({ "200": { content: { "application/json": { schema: { $ref: "#/components/schemas/Gone" } } } } })).toBeUndefined();
  });
});

describe("buildBlueprint", () => {
  it("reads title, version, and names tools without an operationId", () => {
    const bp = buildBlueprint(doc, undefined, "https://pets.test/openapi.json");
    expect(bp).toMatchObject({ serverName: "Pets", serverVersion: "2.1.0" });
    expect(bp.tools.map((t) => t.name)).toEqual(["getPet", "putPetsPetId"]);
    expect(tool(bp, "getPet")["x-mavio-http"]).toEqual({ method: "GET", path: "/pets/{petId}" });
  });

  it("applies path-level and $ref parameters, letting the operation override", () => {
    const bp = buildBlueprint(doc, undefined, "https://pets.test/openapi.json");
    expect(tool(bp, "getPet").properties).toMatchObject({ petId: { type: "integer" } });
    expect(tool(bp, "getPet").required).toEqual(["petId"]);
    expect(tool(bp, "putPetsPetId").properties.petId).toMatchObject({ type: "string" });
    expect(tool(bp, "putPetsPetId").required).toEqual(["petId", "body"]);
  });

  it("makes body schemas self-contained, including recursive ones", () => {
    const schema = tool(buildBlueprint(doc, undefined, "https://pets.test/openapi.json"), "putPetsPetId");
    expect(schema.properties.body).toEqual({ $ref: "#/$defs/Pet" });
    expect(Object.keys(schema.$defs).sort()).toEqual(["Owner", "Pet"]);
    expect(JSON.stringify(schema)).not.toContain("#/components/");
  });

  it("resolves a relative server URL against the document URL", () => {
    expect(buildBlueprint(doc, undefined, "https://pets.test/api/v3/openapi.json").baseUrl).toBe("https://pets.test/api/v3");
    expect(buildBlueprint(doc, "https://fallback.test").baseUrl).toBe("https://fallback.test/api/v3");
    expect(() => buildBlueprint(doc)).toThrow(/relative/);
  });

  it("keeps absolute server URLs, uses the fallback, and rejects a missing base", () => {
    expect(buildBlueprint({ ...doc, servers: [{ url: "https://a.test/v1" }] }, "https://b.test").baseUrl).toBe("https://a.test/v1");
    expect(buildBlueprint({ paths: {} }, "https://b.test").baseUrl).toBe("https://b.test");
    expect(() => buildBlueprint({ paths: {} })).toThrow(/no servers/);
  });

  it("names the reference it cannot resolve", () => {
    const bad = { ...doc, paths: { "/x": { get: { parameters: [{ $ref: "#/components/parameters/Nope" }] } } } };
    expect(() => buildBlueprint(bad, undefined, "https://pets.test/o.json")).toThrow(/components\/parameters\/Nope/);
  });
});

describe("loadOpenApi", () => {
  let server: Server;
  let base: string;
  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url === "/json") res.end(JSON.stringify(doc));
      else if (req.url === "/yaml") res.end("openapi: 3.0.0\ninfo:\n  title: Yaml\npaths: {}\n");
      else res.writeHead(404).end();
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise((r) => server.close(r)));

  it("fetches JSON and YAML and reports HTTP errors", async () => {
    expect((await loadOpenApi({ url: `${base}/json` })).info?.title).toBe("Pets");
    expect((await loadOpenApi({ url: `${base}/yaml` })).info?.title).toBe("Yaml");
    await expect(loadOpenApi({ url: `${base}/missing` })).rejects.toThrow(/404/);
    await expect(loadOpenApi({})).rejects.toThrow(/url or path/);
  });
});
