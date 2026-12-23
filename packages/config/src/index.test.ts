import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig, saveConfig, validateConfig } from "./index.js";

const base = { version: 1, mavio: {}, database: { url: "postgres://x" }, cache: { url: "redis://x" }, auth: {} };
let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "mavio-config-"));
});
afterAll(() => rm(dir, { recursive: true, force: true }));

describe("config", () => {
  it("fills defaults", () => {
    const c = validateConfig(base);
    expect(c.router).toMatchObject({ endpoint: "/mcp", maxResultChars: 60_000 });
    expect(c.trace.retentionDays).toBe(7);
    expect(c.audit.retentionDays).toBe(90);
    expect(c.builtin.enabled).toBe(false);
  });

  it("accepts 0 days (keep forever) and rejects negative or fractional days", () => {
    expect(validateConfig({ ...base, audit: { retentionDays: 0 } }).audit.retentionDays).toBe(0);
    expect(() => validateConfig({ ...base, audit: { retentionDays: -1 } })).toThrow();
    expect(() => validateConfig({ ...base, trace: { retentionDays: 0.5 } })).toThrow();
  });

  it("interpolates env references and names a missing one", async () => {
    const file = join(dir, "env.yaml");
    await writeFile(file, "version: 1\nmavio: {}\ndatabase: { url: '${DB}/x' }\ncache: { url: redis://x }\nauth: {}\n");
    expect((await loadConfig(file, { DB: "postgres://h" })).database.url).toBe("postgres://h/x");
    await expect(loadConfig(file, {})).rejects.toThrow(/DB/);
  });

  it("reports the file and field of an invalid config", async () => {
    const file = join(dir, "bad.yaml");
    await writeFile(file, "version: 2\n");
    await expect(loadConfig(file)).rejects.toThrow(/bad\.yaml[\s\S]*version/);
  });

  it("round-trips through saveConfig", async () => {
    const file = join(dir, "saved.yaml");
    await saveConfig(file, validateConfig(base));
    expect(await loadConfig(file)).toEqual(validateConfig(base));
  });

  it("rejects unsafe builtin and OIDC settings", () => {
    expect(() => validateConfig({ ...base, builtin: { tools: { http_fetch: { enabled: true } } } })).toThrow(/allowHosts/);
    const p = { id: "g", issuer: "https://i.test", clientId: "c", clientSecretRef: "env:S", redirectUri: "https://r.test" };
    expect(() => validateConfig({ ...base, auth: { oidc: { providers: [p, p] } } })).toThrow(/duplicate provider/);
    expect(() =>
      validateConfig({ ...base, auth: { oidc: { providers: [{ ...p, policy: { requireHostedDomain: true } }] } } }),
    ).toThrow(/allowedDomains/);
  });

  it("the shipped example file is valid", async () => {
    const env = new Proxy({} as NodeJS.ProcessEnv, { get: () => "x" });
    const example = fileURLToPath(new URL("../../../mavio.config.example.yaml", import.meta.url));
    expect((await loadConfig(example, env)).version).toBe(1);
  });
});
