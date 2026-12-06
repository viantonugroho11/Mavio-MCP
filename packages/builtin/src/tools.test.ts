import { createServer } from "node:http";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { callBuiltinTool, enabledBuiltinTools, type BuiltinToolsConfig } from "./tools.js";

async function filesConfig(): Promise<BuiltinToolsConfig> {
  const root = await mkdtemp(path.join(tmpdir(), "mavio-files-"));
  return {
    file_read: { enabled: true, root, maxBytes: 100 },
    file_write: { enabled: true, root, maxBytes: 100 },
    time: { enabled: true },
  };
}

describe("enabledBuiltinTools", () => {
  it("lists only tools that are switched on", () => {
    expect(enabledBuiltinTools({}).map((t) => t.name)).toEqual([]);
    expect(enabledBuiltinTools({ time: { enabled: true }, file_read: { enabled: false, root: "/", maxBytes: 1 } }).map((t) => t.name)).toEqual(["time"]);
  });

  it("labels reads as read-only and writes as non-destructive", () => {
    const tools = enabledBuiltinTools({
      file_read: { enabled: true, root: "/", maxBytes: 1 },
      file_write: { enabled: true, root: "/", maxBytes: 1 },
    });
    expect(tools.find((t) => t.name === "file_read")!.annotations.readOnlyHint).toBe(true);
    expect(tools.find((t) => t.name === "file_write")!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
  });
});

describe("files", () => {
  it("writes, reads and lists inside the root", async () => {
    const cfg = await filesConfig();
    const w = await callBuiltinTool(cfg, "file_write", { path: "notes/a.txt", content: "hello" });
    expect(w).toEqual({ isError: false, result: { path: "notes/a.txt", size: 5, replaced: false } });
    const r = await callBuiltinTool(cfg, "file_read", { path: "notes/a.txt" });
    expect(r.result).toMatchObject({ content: "hello" });
    const l = await callBuiltinTool(cfg, "file_read", { path: "notes" });
    expect(l.result).toMatchObject({ entries: [{ name: "a.txt", type: "file" }] });
  });

  it("returns a tool error for escapes and oversize content", async () => {
    const cfg = await filesConfig();
    expect((await callBuiltinTool(cfg, "file_write", { path: "../x", content: "a" })).isError).toBe(true);
    expect((await callBuiltinTool(cfg, "file_write", { path: "big", content: "x".repeat(101) })).isError).toBe(true);
    expect((await callBuiltinTool(cfg, "file_read", { path: "missing" })).isError).toBe(true);
  });

  it("refuses tools that are not enabled", async () => {
    const res = await callBuiltinTool({}, "file_read", { path: "." });
    expect(res).toEqual({ isError: true, result: { error: "built-in tool file_read is not enabled" } });
  });
});

describe("time", () => {
  it("formats a time zone and rejects unknown ones", async () => {
    const cfg = await filesConfig();
    expect((await callBuiltinTool(cfg, "time", { timeZone: "Asia/Jakarta" })).result).toMatchObject({ timeZone: "Asia/Jakarta" });
    expect((await callBuiltinTool(cfg, "time", { timeZone: "Mars/Base" })).isError).toBe(true);
  });
});

describe("http_fetch", () => {
  it("refuses hosts that resolve to loopback even when listed", async () => {
    const server = createServer((_, res) => res.end("secret"));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    try {
      const res = await callBuiltinTool(
        { http_fetch: { enabled: true, allowHosts: ["localhost"], maxBytes: 1000, timeoutMs: 2000 } },
        "http_fetch",
        { url: `http://localhost:${port}/` },
      );
      expect(res.isError).toBe(true);
      expect(JSON.stringify(res.result)).toMatch(/private or reserved/);
    } finally {
      server.close();
    }
  });

  it("refuses hosts that are not on the list", async () => {
    const res = await callBuiltinTool(
      { http_fetch: { enabled: true, allowHosts: ["example.com"], maxBytes: 1000, timeoutMs: 2000 } },
      "http_fetch",
      { url: "https://example.org/" },
    );
    expect(res.isError).toBe(true);
  });
});
