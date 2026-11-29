import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";
import type { MCPFrame } from "@mavio/core";
import {
  MemoryIdempotencyStore,
  frameToHttp,
  requestFingerprint,
  shouldStore,
  validIdempotencyKey,
} from "./space-gateway.js";
import { SpaceGatewayController } from "./space-gateway.controller.js";

const err = (code: number, message = "m", data?: unknown): MCPFrame =>
  ({ jsonrpc: "2.0", id: 1, error: { code, message, data } }) as MCPFrame;

describe("frameToHttp", () => {
  it("maps router errors to HTTP statuses", () => {
    expect(frameToHttp(err(-32003)).status).toBe(403);
    expect(frameToHttp(err(-32001)).status).toBe(404);
    expect(frameToHttp(err(-32602)).status).toBe(422);
    expect(frameToHttp(err(-32011)).status).toBe(429);
    expect(frameToHttp(err(-32029)).status).toBe(429);
    expect(frameToHttp(err(-32010)).status).toBe(503);
    expect(frameToHttp(err(-32000)).status).toBe(502);
    expect(frameToHttp(err(-39999)).status).toBe(500);
  });

  it("passes consent details through", () => {
    const r = frameToHttp(err(-32020, "consent", { consentUrl: "https://x" }));
    expect(r).toEqual({ status: 409, body: { error: "upstream_consent_required", message: "consent", details: { consentUrl: "https://x" } } });
  });

  it("returns tool failures as 200 with isError", () => {
    const ok = { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "boom" }], isError: true } } as MCPFrame;
    expect(frameToHttp(ok)).toEqual({ status: 200, body: { content: [{ type: "text", text: "boom" }], isError: true } });
  });
});

describe("idempotency helpers", () => {
  it("fingerprints independent of key order", () => {
    expect(requestFingerprint("a.b", { x: 1, y: { p: 1, q: 2 } })).toBe(requestFingerprint("a.b", { y: { q: 2, p: 1 }, x: 1 }));
    expect(requestFingerprint("a.b", { x: 1 })).not.toBe(requestFingerprint("a.c", { x: 1 }));
  });

  it("validates keys and storage policy", () => {
    expect(validIdempotencyKey("order-123:v1")).toBe(true);
    expect(validIdempotencyKey("")).toBe(false);
    expect(validIdempotencyKey("has space")).toBe(false);
    expect(shouldStore({ status: 200, body: {} })).toBe(true);
    expect(shouldStore({ status: 403, body: {} })).toBe(true);
    expect(shouldStore({ status: 429, body: {} })).toBe(false);
    expect(shouldStore({ status: 502, body: {} })).toBe(false);
  });

  it("tracks new, in-progress, replay and mismatch", async () => {
    const s = new MemoryIdempotencyStore();
    expect((await s.begin("sc", "k", "fp1")).kind).toBe("new");
    expect((await s.begin("sc", "k", "fp1")).kind).toBe("in_progress");
    await s.complete("sc", "k", "fp1", { status: 200, body: { ok: 1 } });
    expect(await s.begin("sc", "k", "fp1")).toEqual({ kind: "replay", result: { status: 200, body: { ok: 1 } } });
    expect((await s.begin("sc", "k", "fp2")).kind).toBe("mismatch");
    await s.abandon("sc", "k");
    expect((await s.begin("sc", "k", "fp2")).kind).toBe("new");
  });
});

// --- controller ---

const space = (scopes: string[], appActive = true) => ({ appId: "app1", grantId: "g1", scopes, maxEffect: "write", appActive });

function makeReq(token: string | undefined, headers: Record<string, string> = {}): Request {
  const h: Record<string, string> = { ...headers };
  if (token) h.authorization = `Bearer ${token}`;
  return { headers: h, header: (n: string) => h[n.toLowerCase()] } as unknown as Request;
}

function makeRes() {
  const res = {
    statusCode: 200,
    body: undefined as unknown,
    headers: {} as Record<string, string>,
    status(c: number) {
      this.statusCode = c;
      return this;
    },
    json(b: unknown) {
      this.body = b;
      return this;
    },
    setHeader(k: string, v: string) {
      this.headers[k.toLowerCase()] = v;
    },
  };
  return res;
}

describe("SpaceGatewayController", () => {
  const saved = { ...process.env };
  let router: { listVisibleTools: ReturnType<typeof vi.fn>; describeVisibleTool: ReturnType<typeof vi.fn>; invokeAndReturn: ReturnType<typeof vi.fn> };
  let ctl: SpaceGatewayController;
  let scopes: string[];
  let active: boolean;

  beforeEach(() => {
    process.env.MAVIO_SPACE_ENABLED = "true";
    process.env.MAVIO_ADMIN_API_KEY = "admin-key"; // disable dev-root fallback
    scopes = ["tools:read", "server:jira"];
    active = true;
    router = {
      listVisibleTools: vi.fn(async () => [
        { name: "jira.search", server: "jira", tool: "search", description: "d", inputSchema: { type: "object" }, effect: "read" },
      ]),
      describeVisibleTool: vi.fn(async (_p, n: string) =>
        n === "jira.search"
          ? { name: "jira.search", server: "jira", tool: "search", inputSchema: { type: "object" }, effect: "read" }
          : null,
      ),
      invokeAndReturn: vi.fn(async () => ({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "ok" }] } })),
    };
    const spaceRepo = {
      resolveToken: async (t: string) =>
        t === "mst_good"
          ? { principalId: "u1", workspaceId: "ws1", principalType: "user", space: space(scopes, active) }
          : null,
    };
    const rbac = { findByApiKey: async () => ({ id: "k1", type: "service", workspaceId: "ws1" }) };
    ctl = new SpaceGatewayController(router as never, rbac as never, spaceRepo as never, {} as never);
    // Swap Redis for the in-memory store.
    (ctl as unknown as { idempotency: MemoryIdempotencyStore }).idempotency = new MemoryIdempotencyStore();
  });

  afterEach(() => {
    process.env = { ...saved };
  });

  it("is 404 when Space is disabled", async () => {
    process.env.MAVIO_SPACE_ENABLED = "false";
    const res = makeRes();
    await ctl.list(undefined, makeReq("mst_good"), res as unknown as Response);
    expect(res.statusCode).toBe(404);
  });

  it("rejects missing, invalid and non-Space credentials", async () => {
    for (const token of [undefined, "mst_bad", "mk_realkey"]) {
      const res = makeRes();
      await ctl.list(undefined, makeReq(token), res as unknown as Response);
      expect(res.statusCode).toBe(401);
    }
  });

  it("ignores session cookies", async () => {
    const res = makeRes();
    await ctl.list(undefined, makeReq(undefined, { cookie: "mavio_sid=abc" }), res as unknown as Response);
    expect(res.statusCode).toBe(401);
  });

  it("lists visible tools with tools:read", async () => {
    const res = makeRes();
    await ctl.list("jira", makeReq("mst_good"), res as unknown as Response);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ tools: [{ name: "jira.search", server: "jira", tool: "search", description: "d", effect: "read" }] });
    expect(router.listVisibleTools.mock.calls[0]?.[1]).toEqual({ server: "jira" });
  });

  it("requires tools:read to list or describe, not to invoke", async () => {
    scopes = ["server:jira"];
    const res = makeRes();
    await ctl.list(undefined, makeReq("mst_good"), res as unknown as Response);
    expect(res.statusCode).toBe(403);
    const inv = makeRes();
    await ctl.invoke("jira.search:invoke", { q: "x" }, makeReq("mst_good"), inv as unknown as Response);
    expect(inv.statusCode).toBe(200);
  });

  it("denies suspended apps", async () => {
    active = false;
    const res = makeRes();
    await ctl.invoke("jira.search:invoke", {}, makeReq("mst_good"), res as unknown as Response);
    expect(res.statusCode).toBe(403);
  });

  it("describes a tool or 404s when hidden", async () => {
    const res = makeRes();
    await ctl.describe("jira.search", makeReq("mst_good"), res as unknown as Response);
    expect((res.body as { inputSchema: unknown }).inputSchema).toEqual({ type: "object" });
    const miss = makeRes();
    await ctl.describe("jira.delete", makeReq("mst_good"), miss as unknown as Response);
    expect(miss.statusCode).toBe(404);
  });

  it("invokes through the router and maps errors", async () => {
    const res = makeRes();
    await ctl.invoke("jira.search:invoke", { q: "x" }, makeReq("mst_good"), res as unknown as Response);
    expect(router.invokeAndReturn).toHaveBeenCalledWith("jira.search", { q: "x" }, expect.objectContaining({ id: "u1" }));
    expect(res.body).toEqual({ content: [{ type: "text", text: "ok" }], isError: false });

    router.invokeAndReturn.mockResolvedValueOnce(err(-32003, "authz denied: scope"));
    const denied = makeRes();
    await ctl.invoke("jira.search:invoke", {}, makeReq("mst_good"), denied as unknown as Response);
    expect(denied.statusCode).toBe(403);
  });

  it("rejects a non-object body and a path without :invoke", async () => {
    const res = makeRes();
    await ctl.invoke("jira.search:invoke", [1, 2], makeReq("mst_good"), res as unknown as Response);
    expect(res.statusCode).toBe(422);
    const bad = makeRes();
    await ctl.invoke("jira.search", {}, makeReq("mst_good"), bad as unknown as Response);
    expect(bad.statusCode).toBe(404);
  });

  it("replays an idempotent call without re-invoking", async () => {
    const req = () => makeReq("mst_good", { "idempotency-key": "order-1" });
    const a = makeRes();
    await ctl.invoke("jira.search:invoke", { q: "x" }, req(), a as unknown as Response);
    const b = makeRes();
    await ctl.invoke("jira.search:invoke", { q: "x" }, req(), b as unknown as Response);
    expect(router.invokeAndReturn).toHaveBeenCalledTimes(1);
    expect(b.body).toEqual(a.body);
    expect(b.headers["idempotent-replayed"]).toBe("true");

    const c = makeRes();
    await ctl.invoke("jira.search:invoke", { q: "other" }, req(), c as unknown as Response);
    expect(c.statusCode).toBe(422);
  });

  it("does not store upstream failures, so a retry runs again", async () => {
    router.invokeAndReturn.mockResolvedValueOnce(err(-32000, "dispatch failed"));
    const req = () => makeReq("mst_good", { "idempotency-key": "retry-1" });
    const a = makeRes();
    await ctl.invoke("jira.search:invoke", {}, req(), a as unknown as Response);
    expect(a.statusCode).toBe(502);
    const b = makeRes();
    await ctl.invoke("jira.search:invoke", {}, req(), b as unknown as Response);
    expect(b.statusCode).toBe(200);
    expect(router.invokeAndReturn).toHaveBeenCalledTimes(2);
  });

  it("rejects malformed idempotency keys", async () => {
    const res = makeRes();
    await ctl.invoke("jira.search:invoke", {}, makeReq("mst_good", { "idempotency-key": "bad key" }), res as unknown as Response);
    expect(res.statusCode).toBe(400);
  });
});
