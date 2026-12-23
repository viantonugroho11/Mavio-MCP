import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { SpaceError, authorizeUrl, createPkcePair, createSpaceClient, exchangeCode, resultJson } from "./space.js";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe("space client", () => {
  it("invokes a tool with the token, arguments and idempotency key", async () => {
    const fetch = vi.fn(async () => json({ content: [{ type: "text", text: '{"id":1}' }], isError: false }));
    const client = createSpaceClient({ baseUrl: "https://m.test/", getToken: () => "mst_a", fetch });
    const res = await client.tools.invoke("jira.create", { a: 1 }, { idempotencyKey: "k1" });
    expect(resultJson(res)).toEqual({ id: 1 });
    expect(fetch).toHaveBeenCalledWith("https://m.test/space/v1/tools/jira.create:invoke", expect.objectContaining({
      method: "POST",
      body: '{"a":1}',
      headers: { "content-type": "application/json", "idempotency-key": "k1", authorization: "Bearer mst_a" },
    }));
  });

  it("asks for a fresh token once after a 401, then gives up", async () => {
    const fetch = vi.fn(async (_u: unknown, init?: RequestInit) =>
      (init!.headers as Record<string, string>).authorization === "Bearer new" ? json({ tools: [] }) : json({ error: "unauthorized", message: "no" }, 401));
    const getToken = vi.fn(({ refresh }: { refresh: boolean }) => (refresh ? "new" : "old"));
    await expect(createSpaceClient({ baseUrl: "https://m.test", getToken, fetch }).tools.list()).resolves.toEqual([]);
    await expect(createSpaceClient({ baseUrl: "https://m.test", getToken: () => "old", fetch }).tools.list()).rejects.toMatchObject({ status: 401 });
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it("turns refusals and non-JSON answers into SpaceError", async () => {
    const make = (res: Response) => createSpaceClient({ baseUrl: "https://m.test", getToken: () => "t", fetch: async () => res });
    await expect(make(json({ error: "forbidden", message: "scope" }, 403)).tools.get("a.b")).rejects.toMatchObject({ code: "forbidden", message: "scope" });
    await expect(make(new Response("<html>", { status: 502 })).tools.get("a.b")).rejects.toBeInstanceOf(SpaceError);
  });
});

describe("OAuth helpers", () => {
  it("creates an S256 PKCE pair and the authorize URL", async () => {
    const { verifier, challenge } = await createPkcePair();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(challenge).toBe(createHash("sha256").update(verifier).digest("base64url"));
    const url = new URL(authorizeUrl({ baseUrl: "https://m.test", clientId: "c", redirectUri: "https://a.test/cb", scopes: ["tools:read", "server:jira"], state: "s", challenge }));
    expect(url.pathname).toBe("/space/oauth/authorize");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ scope: "tools:read server:jira", code_challenge_method: "S256", state: "s" });
  });

  it("reports an OAuth error", async () => {
    const fetch = async () => json({ error: "invalid_grant", error_description: "used" }, 400);
    await expect(exchangeCode({ baseUrl: "https://m.test", clientId: "c", code: "x", redirectUri: "r", verifier: "v", fetch })).rejects.toMatchObject({ code: "invalid_grant", message: "used" });
  });
});
