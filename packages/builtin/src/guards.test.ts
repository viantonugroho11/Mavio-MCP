import { mkdtemp, mkdir, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { assertUrlAllowed, isBlockedAddress, isHostAllowed, resolveInsideRoot } from "./guards.js";

describe("isBlockedAddress", () => {
  it.each(["127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "not-an-ip"])(
    "blocks %s",
    (ip) => expect(isBlockedAddress(ip)).toBe(true),
  );
  it.each(["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"])("allows %s", (ip) => expect(isBlockedAddress(ip)).toBe(false));
});

describe("isHostAllowed", () => {
  it("matches exact hosts and subdomain wildcards", () => {
    expect(isHostAllowed("api.github.com", ["api.github.com"])).toBe(true);
    expect(isHostAllowed("a.example.com", ["*.example.com"])).toBe(true);
    expect(isHostAllowed("example.com", ["*.example.com"])).toBe(false);
    expect(isHostAllowed("evil-example.com", ["*.example.com"])).toBe(false);
  });
  it("treats an empty list as no hosts", () => {
    expect(isHostAllowed("example.com", [])).toBe(false);
  });
});

describe("assertUrlAllowed", () => {
  it("rejects other schemes, credentials, unlisted hosts and private literals", () => {
    expect(() => assertUrlAllowed("file:///etc/passwd", ["*"])).toThrow(/only http/);
    expect(() => assertUrlAllowed("https://u:p@a.com/", ["a.com"])).toThrow(/credentials/);
    expect(() => assertUrlAllowed("https://b.com/", ["a.com"])).toThrow(/allowHosts/);
    expect(() => assertUrlAllowed("http://127.0.0.1/", ["127.0.0.1"])).toThrow(/private/);
    expect(assertUrlAllowed("https://a.com/x", ["a.com"]).pathname).toBe("/x");
  });
});

describe("resolveInsideRoot", () => {
  it("keeps paths inside the root, including ones that do not exist yet", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "mavio-root-"));
    await expect(resolveInsideRoot(root, "a/b/c.txt")).resolves.toMatch(/a\/b\/c\.txt$/);
    await expect(resolveInsideRoot(root, "../x")).rejects.toThrow(/leaves/);
    await expect(resolveInsideRoot(root, "/etc/passwd")).rejects.toThrow(/relative/);
  });

  it("refuses a symlink that points out of the root", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "mavio-root-"));
    const outside = await mkdtemp(path.join(tmpdir(), "mavio-out-"));
    await mkdir(path.join(root, "ok"));
    await symlink(outside, path.join(root, "escape"));
    await expect(resolveInsideRoot(root, "escape/secret.txt")).rejects.toThrow(/link/);
    await expect(resolveInsideRoot(root, "ok/file.txt")).resolves.toBeTruthy();
  });
});
