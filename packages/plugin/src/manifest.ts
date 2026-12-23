import { satisfies, validRange } from "semver";
import { MAVIO_API_VERSION, type PluginManifest, type PluginPermission } from "@mavio/sdk";

const PERMISSIONS: readonly PluginPermission[] = ["tool:intercept", "network"];

export type ManifestCheck = { ok: true; manifest: Required<PluginManifest> } | { ok: false; error: string };

/** Checks the `mavio` field of a plugin's package.json. */
export function readManifest(raw: unknown): ManifestCheck {
  if (!raw || typeof raw !== "object") return { ok: false, error: "package.json has no mavio field" };
  const m = raw as Record<string, unknown>;
  if (typeof m.mavioApi !== "string" || !validRange(m.mavioApi)) {
    return { ok: false, error: "mavio.mavioApi must be a semver range" };
  }
  if (!satisfies(MAVIO_API_VERSION, m.mavioApi)) {
    return { ok: false, error: `needs plugin API ${m.mavioApi}; this server has ${MAVIO_API_VERSION}` };
  }
  const contributes = (m.contributes ?? {}) as Record<string, unknown>;
  const importers = names(contributes.importers);
  const middleware = names(contributes.middleware);
  if (!importers || !middleware) return { ok: false, error: "mavio.contributes must list names" };
  const unknown = Object.keys(contributes).filter((k) => k !== "importers" && k !== "middleware");
  if (unknown.length) return { ok: false, error: `plugins cannot contribute ${unknown.join(", ")}` };
  const permissions = names(m.permissions);
  const bad = permissions?.find((p) => !PERMISSIONS.includes(p as PluginPermission));
  if (!permissions || bad) return { ok: false, error: `unknown permission ${bad ?? ""}`.trim() };
  if (middleware.length && !permissions.includes("tool:intercept")) {
    return { ok: false, error: "middleware needs the tool:intercept permission" };
  }
  return {
    ok: true,
    manifest: {
      mavioApi: m.mavioApi,
      contributes: { importers, middleware },
      permissions: [...new Set(permissions)].sort() as PluginPermission[],
    },
  };
}

/** What an administrator agrees to. Any change to it asks again. */
export function approvalOf(version: string, manifest: Required<PluginManifest>): string {
  return JSON.stringify({ version, contributes: manifest.contributes, permissions: manifest.permissions });
}

function names(value: unknown): string[] | null {
  if (value === undefined) return [];
  return Array.isArray(value) && value.every((v) => typeof v === "string" && v) ? (value as string[]) : null;
}
