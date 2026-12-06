import { describe, expect, it } from "vitest";
import { MavioConfigSchema } from "@mavio/config";

const base = {
  version: 1,
  mavio: {},
  database: { url: "postgres://x" },
  cache: { url: "redis://x" },
  auth: {},
};

describe("builtin config (ADR-033)", () => {
  it("is off with no tools by default", () => {
    const cfg = MavioConfigSchema.parse(base);
    expect(cfg.builtin).toEqual({ enabled: false, tools: {} });
  });

  it("fills file tool defaults", () => {
    const cfg = MavioConfigSchema.parse({ ...base, builtin: { enabled: true, tools: { file_read: { enabled: true } } } });
    expect(cfg.builtin.tools.file_read).toEqual({ enabled: true, root: "/data/mavio-files", maxBytes: 1_048_576 });
  });

  it("refuses http_fetch with an empty allow-list", () => {
    const r = MavioConfigSchema.safeParse({ ...base, builtin: { enabled: true, tools: { http_fetch: { enabled: true } } } });
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toMatch(/allowHosts/);
  });
});
