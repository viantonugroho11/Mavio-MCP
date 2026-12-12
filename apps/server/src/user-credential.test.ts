import { describe, expect, it, vi } from "vitest";
import type { ServerDescriptor } from "@mavio/core";
import {
  UpstreamProviderRegistry,
  UpstreamTokenService,
  injectUserCredential,
} from "./upstream-auth.module.js";

const metrics = { upstreamTokenDenied: { inc: vi.fn() }, upstreamTokenRefresh: { inc: vi.fn() } };

function svc(stored: string | null) {
  const repo = { get: vi.fn(async () => (stored ? { accessToken: stored } : null)) };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return new UpstreamTokenService(new UpstreamProviderRegistry(), repo as any, metrics as any);
}

const desc = (transport: object, userCredential: object): ServerDescriptor =>
  ({ id: "gh", transport, metadata: { userCredential } }) as unknown as ServerDescriptor;
const principal = { id: "u1", type: "user", workspaceId: "w", scopes: [] } as never;

describe("user-supplied credential", () => {
  it("injects Bearer header by default", () => {
    expect(injectUserCredential({}, "k", "http")).toEqual({ headers: { Authorization: "Bearer k" } });
  });
  it("supports raw custom header and stdio env", () => {
    expect(injectUserCredential({ header: "X-Api-Key", scheme: "" }, "k", "http")).toEqual({
      headers: { "X-Api-Key": "k" },
    });
    expect(injectUserCredential({ envVar: "GH_TOKEN" }, "k", "stdio")).toEqual({ env: { GH_TOKEN: "k" } });
  });
  it("requires credential when user has none", async () => {
    const r = await svc(null).resolveForDispatch(principal, desc({ type: "http" }, { label: "GitHub PAT" }));
    expect(r).toEqual({ kind: "credential_required", serverId: "gh", label: "GitHub PAT" });
  });
  it("is ready when user stored a key", async () => {
    const r = await svc("secret").resolveForDispatch(principal, desc({ type: "http" }, {}));
    expect(r).toEqual({ kind: "ready", injection: { headers: { Authorization: "Bearer secret" } } });
  });
  it("reports connection status", async () => {
    const d = desc({ type: "http" }, {});
    expect((await svc(null).connectionStatus(principal, d)).connected).toBe(false);
    expect((await svc("k").connectionStatus(principal, d)).connected).toBe(true);
  });

  it("multi-field: requires all env vars, injects each into stdio env", async () => {
    const fields = [{ name: "GRAFANA_URL", secret: false }, { name: "GRAFANA_SERVICE_ACCOUNT_TOKEN" }];
    const d = desc({ type: "stdio" }, { fields });
    expect((await svc(JSON.stringify({ GRAFANA_URL: "http://g" })).resolveForDispatch(principal, d)).kind).toBe(
      "credential_required",
    );
    const full = JSON.stringify({ GRAFANA_URL: "http://g", GRAFANA_SERVICE_ACCOUNT_TOKEN: "t" });
    expect(await svc(full).resolveForDispatch(principal, d)).toEqual({
      kind: "ready",
      injection: { env: { GRAFANA_URL: "http://g", GRAFANA_SERVICE_ACCOUNT_TOKEN: "t" } },
    });
  });
});
