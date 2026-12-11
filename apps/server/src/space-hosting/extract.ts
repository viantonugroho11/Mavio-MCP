import crypto from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  BUNDLE_LIMITS,
  BundleRejected,
  checkBundleEntries,
  normalizeEntryPath,
  type BundleLimits,
} from "./bundle-check.js";
import { parseTar } from "./tar.js";

export interface ExtractedBundle {
  sha256: string;
  fileCount: number;
  totalBytes: number;
}

/**
 * Validates a tar bundle and writes it to `destDir` atomically: files go to a
 * sibling temp directory that is renamed into place only after every file is
 * written. A rejected or failed upload leaves no partial version behind.
 */
export async function extractBundle(
  archive: Buffer,
  destDir: string,
  limits: BundleLimits = BUNDLE_LIMITS,
): Promise<ExtractedBundle> {
  if (archive.length > limits.maxBundleBytes) {
    throw new BundleRejected("BUNDLE_TOO_LARGE", "archive exceeds size limit");
  }
  if (existsSync(destDir)) {
    throw new BundleRejected("BAD_PATH", `version directory already exists: ${destDir}`);
  }

  const parsed = parseTar(archive).map((e) => ({
    ...e,
    path: normalizeEntryPath(e.path),
  }));
  const { files, totalBytes } = checkBundleEntries(parsed, limits);

  const byPath = new Map(parsed.map((e) => [e.path, e]));
  const tmpDir = `${destDir}.tmp-${crypto.randomBytes(6).toString("hex")}`;
  await mkdir(path.dirname(destDir), { recursive: true });
  try {
    for (const rel of files) {
      const entry = byPath.get(rel);
      if (!entry) throw new BundleRejected("BAD_PATH", `missing entry: ${rel}`);
      const target = path.join(tmpDir, ...rel.split("/"));
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, entry.data, { flag: "wx" });
    }
    await rename(tmpDir, destDir);
  } catch (err) {
    await rm(tmpDir, { recursive: true, force: true });
    throw err;
  }

  return {
    sha256: crypto.createHash("sha256").update(archive).digest("hex"),
    fileCount: files.length,
    totalBytes,
  };
}
