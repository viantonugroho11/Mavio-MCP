import { describe, expect, it } from "vitest";
import type { Kysely } from "kysely";
import type { Database } from "./schema.js";
import { TraceRepository, type TraceInput } from "./trace-repo.js";

async function stored(over: Partial<TraceInput>): Promise<Record<string, string>> {
  let row: Record<string, string> = {};
  const chain = {
    values: (v: Record<string, string>) => ((row = v), chain),
    returning: () => chain,
    executeTakeFirstOrThrow: async () => ({ id: "t1" }),
  };
  const db = { insertInto: () => chain } as unknown as Kysely<Database>;
  await new TraceRepository(db).insert({
    principalId: null, workspaceId: "default", serverId: "s", toolName: "t",
    clientRequest: {}, backendRequest: {}, backendResponse: {}, clientResponse: {},
    hops: [], failStage: null, schemaDiff: null, nodeId: null, latencyMs: 1, ...over,
  });
  return row;
}

describe("trace redaction", () => {
  it("redacts the client response too", async () => {
    const row = await stored({ clientResponse: { result: { password: "hunter2" } } });
    expect(row.client_response).not.toContain("hunter2");
  });

  it.each(["access_token", "refreshToken", "client_secret", "apiKey", "X-Api-Key", "db_password", "Private-Key"])(
    "redacts %s",
    async (key) => {
      const row = await stored({ backendRequest: { headers: { [key]: "s3cr3t" } } });
      expect(row.backend_request).not.toContain("s3cr3t");
    },
  );

  it("redacts secrets inside JSON text and bearer strings", async () => {
    const row = await stored({
      clientResponse: { result: { content: [{ type: "text", text: '{"access_token":"s3cr3t","ok":1}' }] } },
      backendResponse: { error: "rejected Bearer s3cr3t.abc" },
    });
    expect(row.client_response).not.toContain("s3cr3t");
    expect(row.backend_response).not.toContain("s3cr3t");
  });

  it("redacts below any nesting depth", async () => {
    let deep: Record<string, unknown> = { password: "hunter2" };
    for (let i = 0; i < 60; i++) deep = { deep };
    expect((await stored({ backendResponse: deep })).backend_response).not.toContain("hunter2");
  });

  it("keeps ordinary fields readable", async () => {
    const row = await stored({ clientRequest: { args: { maxTokens: 5, pageToken: "p2", author: "x", text: "hi" } } });
    expect(JSON.parse(row.client_request!)).toEqual({ args: { maxTokens: 5, pageToken: "p2", author: "x", text: "hi" } });
  });
});
