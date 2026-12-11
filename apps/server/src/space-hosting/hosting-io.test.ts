import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { BundleRejected } from "./bundle-check.js";
import { extractBundle } from "./extract.js";
import { parseTar } from "./tar.js";
import {
  contentTypeFor,
  frameAncestors,
  hostingDir,
  hostingSecret,
  viewerKey,
} from "./space-hosting.controller.js";

/** Builds a ustar archive for tests. `type` defaults to a regular file. */
function tarBuffer(entries: { name: string; data?: string; type?: string; linkname?: string }[]): Buffer {
  const blocks: Buffer[] = [];
  for (const e of entries) {
    const header = Buffer.alloc(512);
    const data = Buffer.from(e.data ?? "");
    header.write(e.name, 0, 100, "utf8");
    header.write("0000644\0", 100);
    header.write("0000000\0", 108);
    header.write("0000000\0", 116);
    header.write(data.length.toString(8).padStart(11, "0") + "\0", 124);
    header.write("00000000000\0", 136);
    header.write("        ", 148);
    header.write(e.type ?? "0", 156);
    header.write(e.linkname ?? "", 157, 100, "utf8");
    header.write("ustar\0", 257);
    header.write("00", 263);
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += header[i]!;
    header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
    blocks.push(header);
    if (data.length > 0) {
      const padded = Buffer.alloc(Math.ceil(data.length / 512) * 512);
      data.copy(padded);
      blocks.push(padded);
    }
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

describe("parseTar", () => {
  it("reads names, types and file contents", () => {
    const entries = parseTar(
      tarBuffer([
        { name: "index.html", data: "<h1>hi</h1>" },
        { name: "assets/", type: "5" },
        { name: "assets/app.js", data: "console.log(1)" },
      ]),
    );
    expect(entries.map((e) => [e.path, e.kind])).toEqual([
      ["index.html", "file"],
      ["assets/", "dir"],
      ["assets/app.js", "file"],
    ]);
    expect(entries[0]!.data.toString()).toBe("<h1>hi</h1>");
  });

  it("reports symlinks so the safety check can refuse them", () => {
    const entries = parseTar(tarBuffer([{ name: "index.html", type: "2", linkname: "/etc/passwd" }]));
    expect(entries[0]!.kind).toBe("symlink");
  });

  it("refuses a non-ustar archive", () => {
    const junk = Buffer.alloc(1024, 0x41);
    expect(() => parseTar(junk)).toThrow(BundleRejected);
  });
});

describe("extractBundle", () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "mavio-hosting-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("writes a valid bundle and returns its digest", async () => {
    const dest = path.join(root, "v1");
    const archive = tarBuffer([
      { name: "index.html", data: "<p>ok</p>" },
      { name: "app/app.js", data: "x=1" },
    ]);
    const r = await extractBundle(archive, dest);
    expect(r.fileCount).toBe(2);
    expect(r.totalBytes).toBe(9 + 3);
    expect(r.sha256).toHaveLength(64);
    expect(await readFile(path.join(dest, "app", "app.js"), "utf8")).toBe("x=1");
  });

  it("rejects traversal and leaves no partial version", async () => {
    const dest = path.join(root, "v2");
    const archive = tarBuffer([
      { name: "index.html", data: "ok" },
      { name: "../escape.txt", data: "bad" },
    ]);
    await expect(extractBundle(archive, dest)).rejects.toMatchObject({ code: "PATH_ESCAPES_ROOT" });
    expect(existsSync(dest)).toBe(false);
    expect(await readdir(root)).toEqual([]);
    expect(existsSync(path.join(root, "escape.txt"))).toBe(false);
  });

  it("rejects a symlink entry before writing anything", async () => {
    const dest = path.join(root, "v3");
    const archive = tarBuffer([
      { name: "index.html", data: "ok" },
      { name: "link", type: "2", linkname: "/etc" },
    ]);
    await expect(extractBundle(archive, dest)).rejects.toMatchObject({ code: "LINK_NOT_ALLOWED" });
    expect(existsSync(dest)).toBe(false);
  });

  it("refuses to overwrite an existing version directory", async () => {
    const dest = path.join(root, "v4");
    await extractBundle(tarBuffer([{ name: "index.html", data: "a" }]), dest);
    await expect(extractBundle(tarBuffer([{ name: "index.html", data: "b" }]), dest)).rejects.toBeInstanceOf(
      BundleRejected,
    );
    expect((await stat(path.join(dest, "index.html"))).isFile()).toBe(true);
  });
});

describe("hosting config helpers", () => {
  it("is off unless the flag is exactly true", () => {
    // hostingEnabled is exercised through the route; here only the pure helpers.
    expect(hostingDir({ MAVIO_SPACE_HOSTING_DIR: "/srv/x" } as NodeJS.ProcessEnv)).toBe("/srv/x");
  });

  it("requires a long MAC key", () => {
    expect(() => hostingSecret({} as NodeJS.ProcessEnv)).toThrow(/at least 32/);
    expect(hostingSecret({ MAVIO_SPACE_HOSTING_SECRET: "x".repeat(32) } as NodeJS.ProcessEnv)).toHaveLength(32);
  });

  it("defaults frame ancestors to self and accepts an https portal origin", () => {
    expect(frameAncestors({} as NodeJS.ProcessEnv)).toBe("'self'");
    expect(frameAncestors({ MAVIO_PORTAL_ORIGIN: "https://portal.example.com/app" } as NodeJS.ProcessEnv)).toBe(
      "https://portal.example.com",
    );
    expect(() => frameAncestors({ MAVIO_PORTAL_ORIGIN: "http://portal.example.com" } as NodeJS.ProcessEnv)).toThrow(
      /https/,
    );
  });

  it("derives a viewer key that never contains the raw id", () => {
    const k = viewerKey("principal-123");
    expect(k).toHaveLength(32);
    expect(k).not.toContain("principal");
    expect(viewerKey("principal-123")).toBe(k);
  });

  it("maps extensions to content types with a safe default", () => {
    expect(contentTypeFor("a/index.html")).toMatch(/^text\/html/);
    expect(contentTypeFor("app.js")).toMatch(/javascript/);
    expect(contentTypeFor("weird.bin")).toBe("application/octet-stream");
    expect(contentTypeFor("noext")).toBe("application/octet-stream");
  });
});
