import { describe, expect, it } from "vitest";
import path from "node:path";
import {
  BundleRejected,
  checkBundleEntries,
  normalizeEntryPath,
  type BundleEntry,
} from "./bundle-check.js";
import {
  bundleHeaders,
  buildSigSegment,
  resolveBundlePath,
  verifySigSegment,
} from "./serve.js";

const file = (p: string, size = 10, compressedSize?: number): BundleEntry => ({
  path: p,
  kind: "file",
  size,
  compressedSize,
});

function rejectCode(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    return e instanceof BundleRejected ? e.code : "OTHER";
  }
  return undefined;
}

describe("normalizeEntryPath", () => {
  it("strips ./ and keeps normal nested paths", () => {
    expect(normalizeEntryPath("./assets//app.js")).toBe("assets/app.js");
  });

  it("rejects traversal, absolute, drive, backslash and NUL", () => {
    expect(rejectCode(() => normalizeEntryPath("../evil"))).toBe("PATH_ESCAPES_ROOT");
    expect(rejectCode(() => normalizeEntryPath("a/../../evil"))).toBe("PATH_ESCAPES_ROOT");
    expect(rejectCode(() => normalizeEntryPath("/etc/passwd"))).toBe("ABSOLUTE_PATH");
    expect(rejectCode(() => normalizeEntryPath("C:/x"))).toBe("ABSOLUTE_PATH");
    expect(rejectCode(() => normalizeEntryPath("a\\b"))).toBe("BAD_PATH");
    expect(rejectCode(() => normalizeEntryPath("a\0b"))).toBe("BAD_PATH");
  });
});

describe("checkBundleEntries", () => {
  it("accepts a bundle with index.html and assets", () => {
    const r = checkBundleEntries([file("index.html"), file("app/app.js", 100)]);
    expect(r.files).toEqual(["index.html", "app/app.js"]);
    expect(r.totalBytes).toBe(110);
  });

  it("requires index.html at the root", () => {
    expect(rejectCode(() => checkBundleEntries([file("app/index.html")]))).toBe("NO_INDEX");
  });

  it("refuses symlinks and hardlinks even with a clean path", () => {
    const link: BundleEntry = { path: "index.html", kind: "symlink", size: 0 };
    expect(rejectCode(() => checkBundleEntries([link]))).toBe("LINK_NOT_ALLOWED");
    const hard: BundleEntry = { path: "index.html", kind: "hardlink", size: 0 };
    expect(rejectCode(() => checkBundleEntries([hard]))).toBe("LINK_NOT_ALLOWED");
  });

  it("refuses unsupported entry types (devices, fifos)", () => {
    const dev: BundleEntry = { path: "index.html", kind: "other", size: 0 };
    expect(rejectCode(() => checkBundleEntries([dev]))).toBe("UNSUPPORTED_ENTRY");
  });

  it("refuses a zip bomb by compression ratio", () => {
    const bomb = file("index.html", 1_000_000, 100);
    expect(rejectCode(() => checkBundleEntries([bomb]))).toBe("ZIP_BOMB");
  });

  it("enforces file count, entry size and total size limits", () => {
    const limits = { maxBundleBytes: 100, maxFiles: 2, maxEntryBytes: 60, maxCompressionRatio: 100 };
    expect(rejectCode(() => checkBundleEntries([file("index.html"), file("a"), file("b")], limits))).toBe(
      "TOO_MANY_FILES",
    );
    expect(rejectCode(() => checkBundleEntries([file("index.html", 61)], limits))).toBe("ENTRY_TOO_LARGE");
    expect(
      rejectCode(() => checkBundleEntries([file("index.html", 50), file("a", 51)], limits)),
    ).toBe("BUNDLE_TOO_LARGE");
  });

  it("rejects duplicate normalized paths", () => {
    expect(rejectCode(() => checkBundleEntries([file("index.html"), file("./index.html")]))).toBe("BAD_PATH");
  });

  it("does not count directory entries toward bytes", () => {
    const dir: BundleEntry = { path: "assets/", kind: "dir", size: 0 };
    const r = checkBundleEntries([file("index.html"), dir]);
    expect(r.files).toEqual(["index.html"]);
  });
});

describe("resolveBundlePath", () => {
  const root = path.resolve("/srv/spaces/acme/v1");

  it("maps directory requests to index.html", () => {
    expect(resolveBundlePath(root, "")).toBe(path.join(root, "index.html"));
    expect(resolveBundlePath(root, "docs/")).toBe(path.join(root, "docs", "index.html"));
  });

  it("maps plain files inside the root", () => {
    expect(resolveBundlePath(root, "app/app.js")).toBe(path.join(root, "app", "app.js"));
  });

  it("refuses traversal, including percent-encoded", () => {
    expect(resolveBundlePath(root, "../secret")).toBeNull();
    expect(resolveBundlePath(root, "..%2Fsecret")).toBeNull();
    expect(resolveBundlePath(root, "%2e%2e/%2e%2e/etc/passwd")).toBeNull();
    expect(resolveBundlePath(root, "a%5C..%5Cb")).toBeNull();
  });

  it("refuses malformed encoding and NUL", () => {
    expect(resolveBundlePath(root, "%E0%A4%A")).toBeNull();
    expect(resolveBundlePath(root, "a%00b")).toBeNull();
  });
});

describe("capability sig", () => {
  const secret = "test-secret";
  const now = 1_000;

  it("verifies a fresh sig for the same Space and viewer", () => {
    const seg = buildSigSegment(secret, "acme", "u1", now + 60);
    expect(verifySigSegment(secret, "acme", "u1", seg, now)).toBe(true);
  });

  it("rejects another Space, another viewer, another secret", () => {
    const seg = buildSigSegment(secret, "acme", "u1", now + 60);
    expect(verifySigSegment(secret, "other", "u1", seg, now)).toBe(false);
    expect(verifySigSegment(secret, "acme", "u2", seg, now)).toBe(false);
    expect(verifySigSegment("different", "acme", "u1", seg, now)).toBe(false);
  });

  it("rejects an expired sig and a tampered expiry", () => {
    const seg = buildSigSegment(secret, "acme", "u1", now + 60);
    expect(verifySigSegment(secret, "acme", "u1", seg, now + 61)).toBe(false);
    const dot = seg.indexOf(".");
    const tampered = `${now + 9999}${seg.slice(dot)}`;
    expect(verifySigSegment(secret, "acme", "u1", tampered, now)).toBe(false);
  });

  it("rejects malformed segments", () => {
    expect(verifySigSegment(secret, "acme", "u1", "nodot", now)).toBe(false);
    expect(verifySigSegment(secret, "acme", "u1", ".abc", now)).toBe(false);
    expect(verifySigSegment(secret, "acme", "u1", "abc.", now)).toBe(false);
  });
});

describe("bundleHeaders", () => {
  it("blocks network access and frames other than the portal", () => {
    const h = bundleHeaders("'self'");
    const csp = h["Content-Security-Policy"];
    expect(csp).toContain("connect-src 'none'");
    expect(csp).toContain("frame-ancestors 'self'");
    expect(csp).not.toContain("unsafe-eval");
    expect(h["X-Content-Type-Options"]).toBe("nosniff");
    expect(h["Referrer-Policy"]).toBe("no-referrer");
  });
});
