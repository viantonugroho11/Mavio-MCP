import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TransportDescriptor } from "@mavio/core";
import { importMcp } from "./index.js";

/** A real MCP server over stdio. `FAIL` names the method it should reject. */
const SERVER = `
const rl = require("node:readline").createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const { id, method } = JSON.parse(line);
  if (id === undefined) return;
  const reply = (body) => console.log(JSON.stringify({ jsonrpc: "2.0", id, ...body }));
  if (process.env.FAIL === method) return reply({ error: { code: -1, message: "nope" } });
  if (method === "initialize") return reply({ result: { serverInfo: { name: "fake", version: "9.9" } } });
  reply({ result: { tools: [
    { name: "read", description: "Read", inputSchema: { type: "object", properties: { p: { type: "string" } } },
      annotations: { readOnlyHint: true, title: "Read it", bogus: 1 } },
    { name: "bare" }, { description: "no name" }, null ] } });
});`;

let dir: string;
const transport = (env: Record<string, string> = {}): TransportDescriptor => ({
  type: "stdio",
  command: process.execPath,
  args: [join(dir, "server.cjs")],
  env,
});

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "mavio-import-mcp-"));
  await writeFile(join(dir, "server.cjs"), SERVER);
});
afterAll(() => rm(dir, { recursive: true, force: true }));

describe("importMcp", () => {
  it("mirrors the tools of a running server and skips malformed ones", async () => {
    const bp = await importMcp({ transport: transport() });
    expect(bp).toMatchObject({ serverName: "fake", serverVersion: "9.9" });
    expect(bp.tools).toEqual([
      {
        name: "read",
        description: "Read",
        inputSchema: { type: "object", properties: { p: { type: "string" } } },
        annotations: { readOnlyHint: true, title: "Read it" },
      },
      { name: "bare", description: undefined, inputSchema: { type: "object", properties: {} }, annotations: undefined },
    ]);
  });

  it("prefers the given name and surfaces upstream errors", async () => {
    expect((await importMcp({ transport: transport(), name: "mine" })).serverName).toBe("mine");
    await expect(importMcp({ transport: transport({ FAIL: "initialize" }) })).rejects.toThrow(/initialize failed: nope/);
    await expect(importMcp({ transport: transport({ FAIL: "tools/list" }) })).rejects.toThrow(/tools\/list failed: nope/);
  });
});
