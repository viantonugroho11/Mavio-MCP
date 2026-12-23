import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { dispatchGraphql, importGraphql, type GraphqlDispatchMeta } from "./index.js";

const named = (kind: string, name: string) => ({ kind, name, ofType: null });
const nonNull = (ofType: object) => ({ kind: "NON_NULL", name: null, ofType });
const schema = {
  queryType: { name: "Query" },
  mutationType: { name: "Mutation" },
  types: [
    { name: "Query", kind: "OBJECT", fields: [{ name: "user", description: "Find a user", args: [{ name: "id", type: nonNull(named("SCALAR", "ID")) }], type: named("OBJECT", "User") }] },
    { name: "Mutation", kind: "OBJECT", fields: [{ name: "addUser", args: [{ name: "input", type: nonNull(named("INPUT_OBJECT", "UserInput")) }], type: named("SCALAR", "Boolean") }] },
    {
      name: "User",
      kind: "OBJECT",
      fields: [
        { name: "name", args: [], type: named("SCALAR", "String") },
        { name: "friend", args: [], type: named("OBJECT", "User") },
        { name: "posts", args: [{ name: "first", type: nonNull(named("SCALAR", "Int")) }], type: named("SCALAR", "String") },
      ],
    },
    { name: "UserInput", kind: "INPUT_OBJECT", inputFields: [{ name: "role", type: nonNull(named("ENUM", "Role")) }, { name: "age", type: named("SCALAR", "Int") }] },
    { name: "Role", kind: "ENUM", enumValues: [{ name: "ADMIN" }, { name: "USER" }] },
  ],
};

let server: Server;
let endpoint: string;
let reply: { status: number; body: unknown };
let last: { headers: Record<string, unknown>; body: { query: string; variables: unknown } };

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      last = { headers: req.headers, body: JSON.parse(raw) };
      res.writeHead(reply.status, { "content-type": "application/json" }).end(JSON.stringify(reply.body));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/graphql`;
});
afterAll(() => new Promise((r) => server.close(r)));
beforeEach(() => {
  reply = { status: 200, body: { data: { __schema: schema } } };
});

describe("importGraphql", () => {
  it("turns queries and mutations into tools", async () => {
    const bp = await importGraphql({ endpoint, headers: { authorization: "Bearer t" } });
    expect(last.headers.authorization).toBe("Bearer t");
    expect(bp.tools.map((t) => t.name)).toEqual(["query_user", "mutation_addUser"]);
    const query = bp.tools[0]!.inputSchema as Record<string, any>;
    expect(query).toMatchObject({ required: ["id"], properties: { id: { type: "string" } } });
    // Recursive types stop, and fields that need arguments are left out.
    expect(query["x-mavio-graphql"].selection).toBe("__typename name");
    expect((bp.tools[1]!.inputSchema as Record<string, any>).properties.input).toMatchObject({
      required: ["role"],
      properties: { role: { enum: ["ADMIN", "USER"] }, age: { type: "integer" } },
    });
  });

  it("reports HTTP, GraphQL and empty-schema failures", async () => {
    reply = { status: 500, body: {} };
    await expect(importGraphql({ endpoint })).rejects.toThrow(/500/);
    reply = { status: 200, body: { errors: [{ message: "introspection disabled" }] } };
    await expect(importGraphql({ endpoint })).rejects.toThrow(/introspection disabled/);
    reply = { status: 200, body: {} };
    await expect(importGraphql({ endpoint })).rejects.toThrow(/no schema/);
  });
});

it("dispatches with typed variables and drops missing arguments", async () => {
  const bp = await importGraphql({ endpoint });
  const meta = (bp.tools[0]!.inputSchema as Record<string, any>)["x-mavio-graphql"] as GraphqlDispatchMeta;
  reply = { status: 200, body: { data: { result: { name: "Ana" } } } };
  expect(await dispatchGraphql(endpoint, meta, { id: "1", junk: true })).toEqual(reply.body);
  expect(last.body).toEqual({
    query: "query MavioCall($id: ID!) { result: user(id: $id) { __typename name } }",
    variables: { id: "1" },
  });
});
