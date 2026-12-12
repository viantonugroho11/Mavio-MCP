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

describe("files tools", () => {
  async function filesOnly(): Promise<BuiltinToolsConfig> {
    const root = await mkdtemp(path.join(tmpdir(), "mavio-files-tools-"));
    return { files: { enabled: true, root, maxBytes: 100 } };
  }

  it("lists the five files tools when enabled", () => {
    const names = enabledBuiltinTools({ files: { enabled: true, root: "/", maxBytes: 1 } }).map((t) => t.name);
    expect(names).toEqual(["mavio_files_list", "mavio_files_stat", "mavio_files_read", "mavio_files_write", "mavio_files_delete"]);
  });

  it("writes, reads, stats, lists and deletes a file", async () => {
    const cfg = await filesOnly();
    const w = await callBuiltinTool(cfg, "mavio_files_write", { path: "notes/a.txt", content: "halo" });
    expect(w.isError).toBe(false);
    const r = await callBuiltinTool(cfg, "mavio_files_read", { path: "notes/a.txt" });
    expect(r.result).toMatchObject({ content: "halo" });
    const s = await callBuiltinTool(cfg, "mavio_files_stat", { path: "notes/a.txt" });
    expect(s.result).toMatchObject({ type: "file", size: 4 });
    const l = await callBuiltinTool(cfg, "mavio_files_list", { path: "notes" });
    expect(l.result).toMatchObject({ entries: [{ name: "a.txt", type: "file" }] });
    const d = await callBuiltinTool(cfg, "mavio_files_delete", { path: "notes/a.txt" });
    expect(d.result).toMatchObject({ deleted: true });
  });

  it("refuses paths that leave the root and folder deletes", async () => {
    const cfg = await filesOnly();
    const escape = await callBuiltinTool(cfg, "mavio_files_read", { path: "../../etc/passwd" });
    expect(escape.isError).toBe(true);
    await callBuiltinTool(cfg, "mavio_files_write", { path: "dir/x.txt", content: "x" });
    const folder = await callBuiltinTool(cfg, "mavio_files_delete", { path: "dir" });
    expect(folder.isError).toBe(true);
  });
});

describe("jots and spaces tools", () => {
  async function sitesConfig(): Promise<BuiltinToolsConfig> {
    const root = await mkdtemp(path.join(tmpdir(), "mavio-sites-"));
    return {
      jots: { enabled: true, root: path.join(root, "jots"), maxBytes: 10_000 },
      spaces: { enabled: true, root: path.join(root, "spaces"), maxBytes: 10_000 },
    };
  }

  it("lists the jot and space tools by kind", () => {
    const names = enabledBuiltinTools({ jots: { enabled: true, root: "/", maxBytes: 1 } }).map((t) => t.name);
    expect(names).toEqual(["mavio_deploy_artifact", "mavio_update_artifact", "mavio_list_artifacts", "mavio_list_artifact_files", "mavio_delete_artifact"]);
    const spaces = enabledBuiltinTools({ spaces: { enabled: true, root: "/", maxBytes: 1 } }).map((t) => t.name);
    expect(spaces).toEqual(["mavio_deploy_site", "mavio_update_site", "mavio_list_sites", "mavio_list_site_files", "mavio_delete_site"]);
  });

  it("deploys, updates, lists and deletes a jot", async () => {
    const cfg = await sitesConfig();
    const d = await callBuiltinTool(cfg, "mavio_deploy_artifact", { name: "demo", files: { "index.html": "<h1>hi</h1>" } });
    expect(d.result).toMatchObject({ name: "demo", url: "/j/demo/" });
    await callBuiltinTool(cfg, "mavio_update_artifact", { name: "demo", files: { "css/a.css": "h1{}" } });
    const files = await callBuiltinTool(cfg, "mavio_list_artifact_files", { name: "demo" });
    expect((files.result as { files: Array<{ path: string }> }).files.map((f) => f.path).sort()).toEqual(["css/a.css", "index.html"]);
    expect((await callBuiltinTool(cfg, "mavio_list_artifacts", {})).result).toEqual({ artifacts: ["demo"] });
    expect((await callBuiltinTool(cfg, "mavio_delete_artifact", { name: "demo" })).result).toMatchObject({ deleted: true });
  });

  it("rejects bad names, missing index.html and paths that leave the site", async () => {
    const cfg = await sitesConfig();
    expect((await callBuiltinTool(cfg, "mavio_deploy_artifact", { name: "../x", files: { "index.html": "x" } })).isError).toBe(true);
    expect((await callBuiltinTool(cfg, "mavio_deploy_artifact", { name: "ok", files: { "a.txt": "x" } })).isError).toBe(true);
    expect((await callBuiltinTool(cfg, "mavio_deploy_site", { name: "ok", files: { "index.html": "x", "../../evil": "y" } })).isError).toBe(true);
  });
});

describe("browser tools", () => {
  const cfg: BuiltinToolsConfig = { browser: { enabled: true, allowHosts: ["example.com"], maxBytes: 1000, timeoutMs: 1000 } };

  it("lists the three browser tools when enabled", () => {
    expect(enabledBuiltinTools(cfg).map((t) => t.name)).toEqual([
      "mavio_browser_navigate",
      "mavio_browser_read_text",
      "mavio_browser_tabs",
    ]);
  });

  it("refuses hosts outside the allow-list", async () => {
    const res = await callBuiltinTool(cfg, "mavio_browser_navigate", { url: "https://evil.test/" });
    expect(res.isError).toBe(true);
  });

  it("reads text and lists tabs only after a navigate", async () => {
    expect((await callBuiltinTool(cfg, "mavio_browser_read_text", {})).isError).toBe(true);
    expect((await callBuiltinTool(cfg, "mavio_browser_tabs", {})).result).toEqual({ tabs: [] });
  });
});
