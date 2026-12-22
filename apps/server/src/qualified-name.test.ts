import { describe, expect, it } from "vitest";
import { parseToolName, withAccountOverrides } from "./qualified-name.js";

describe("parseToolName", () => {
  it("parses plain serverId.toolName as default account", () => {
    expect(parseToolName("grafana.query_prometheus")).toEqual({
      serverId: "grafana",
      toolName: "query_prometheus",
    });
  });

  it("parses serverId@accountId.toolName", () => {
    expect(parseToolName("grafana@acc_1a2b.query_prometheus")).toEqual({
      serverId: "grafana",
      accountId: "acc_1a2b",
      toolName: "query_prometheus",
    });
  });

  it("keeps dots inside the tool name", () => {
    expect(parseToolName("srv@acc.a.b")?.toolName).toBe("a.b");
  });

  it("rejects missing namespace or empty parts", () => {
    expect(parseToolName("nodot")).toBeNull();
    expect(parseToolName("srv.")).toBeNull();
    expect(parseToolName("@acc.tool")).toBeNull();
    expect(parseToolName("srv@.tool")).toBeNull();
    expect(parseToolName(".tool")).toBeNull();
  });
});

describe("withAccountOverrides", () => {
  const base = {
    id: "grafana",
    transport: { type: "http", url: "https://prod.example.com" },
  } as never;

  it("returns the same descriptor when no overrides", () => {
    expect(withAccountOverrides(base, {})).toBe(base);
  });

  it("merges overrides over the server transport without mutating it", () => {
    const out = withAccountOverrides(base, { url: "https://staging.example.com" });
    expect((out as { transport: { url: string } }).transport.url).toBe("https://staging.example.com");
    expect((base as { transport: { url: string } }).transport.url).toBe("https://prod.example.com");
  });
});
