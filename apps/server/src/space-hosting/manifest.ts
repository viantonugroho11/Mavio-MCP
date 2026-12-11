import { readFile } from "node:fs/promises";
import path from "node:path";
import { BundleRejected } from "./bundle-check.js";

/**
 * ADR-034 manifest: `manifest.json` at the bundle root. Declares the tools the
 * page may call as `integration.tool`. Anything the page calls outside this list
 * is refused by the bridge (TOOL_NOT_DECLARED).
 */

export const MAX_DECLARED_TOOLS = 100;
const TOOL_REF = /^[a-z0-9_-]+\.[A-Za-z0-9_.-]+$/;

export interface Manifest {
  tools: string[];
}

export function parseManifest(text: string): Manifest {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new BundleRejected("BAD_MANIFEST", "manifest.json is not valid JSON");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new BundleRejected("BAD_MANIFEST", "manifest.json must be an object");
  }
  const tools = (raw as { tools?: unknown }).tools;
  if (!Array.isArray(tools) || !tools.every((t) => typeof t === "string")) {
    throw new BundleRejected("BAD_MANIFEST", "manifest.tools must be an array of strings");
  }
  if (tools.length > MAX_DECLARED_TOOLS) {
    throw new BundleRejected("BAD_MANIFEST", `at most ${MAX_DECLARED_TOOLS} declared tools`);
  }
  for (const t of tools as string[]) {
    if (!TOOL_REF.test(t)) throw new BundleRejected("BAD_MANIFEST", `invalid tool reference: ${t}`);
  }
  return { tools: [...new Set(tools as string[])] };
}

/** Reads and validates the manifest of an extracted bundle directory. */
export async function readManifest(dir: string): Promise<Manifest> {
  let text: string;
  try {
    text = await readFile(path.join(dir, "manifest.json"), "utf8");
  } catch {
    throw new BundleRejected("NO_MANIFEST", "bundle must contain manifest.json at its root");
  }
  return parseManifest(text);
}
