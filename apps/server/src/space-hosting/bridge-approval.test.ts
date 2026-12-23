import { describe, expect, it } from "vitest";
import { decideCall, modeForViewer, defaultMode, normalizeEffect } from "./approval.js";
import {
  BridgeRefused,
  CallRateLimiter,
  containsVaultReference,
  validateCallMessage,
  validateOpenLink,
  validateRoute,
} from "./bridge.js";
import { BRIDGE_SDK_JS } from "./sdk.js";

function refusedCode(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    return e instanceof BridgeRefused ? e.code : "OTHER";
  }
  return undefined;
}

describe("approval defaults", () => {
  it("read never asks, write defaults to auto, destructive defaults to ask", () => {
    expect(decideCall({ effect: "read", storedMode: "ask", confirmed: false })).toEqual({ outcome: "allow" });
    expect(defaultMode("write")).toBe("auto");
    expect(decideCall({ effect: "write", storedMode: undefined, confirmed: false })).toEqual({ outcome: "allow" });
    expect(decideCall({ effect: "destructive", storedMode: undefined, confirmed: false })).toEqual({ outcome: "confirm" });
  });

  it("unlabelled or unknown effects count as destructive", () => {
    expect(normalizeEffect(undefined)).toBe("destructive");
    expect(normalizeEffect("delete")).toBe("destructive");
    expect(normalizeEffect("write")).toBe("write");
  });

  it("a stored ask on a write tool asks until the call is confirmed", () => {
    expect(decideCall({ effect: "write", storedMode: "ask", confirmed: false })).toEqual({ outcome: "confirm" });
    expect(decideCall({ effect: "write", storedMode: "ask", confirmed: true })).toEqual({ outcome: "allow" });
  });

  it("an owner's auto on a destructive tool does not apply to other viewers", () => {
    const mode = (effect: "write" | "destructive", runsAsOwner: boolean) => modeForViewer({ effect, storedMode: "auto", runsAsOwner });
    expect(mode("destructive", false)).toBe("ask");
    expect(mode("destructive", true)).toBe("auto");
    expect(mode("write", false)).toBe("auto");
  });

  it("a stored auto on a destructive tool runs only because a person set it", () => {
    expect(decideCall({ effect: "destructive", storedMode: "auto", confirmed: false })).toEqual({ outcome: "allow" });
  });
});

describe("validateCallMessage", () => {
  const declared = new Set(["github.list_prs", "jira.create_issue"]);
  const good = { type: "call", id: "r1", integration: "github", tool: "list_prs", args: { repo: "a/b" } };

  it("accepts a declared call with plain args", () => {
    const m = validateCallMessage(good, declared);
    expect(m.integration).toBe("github");
    expect("confirmed" in m).toBe(false);
  });

  it("refuses an undeclared tool", () => {
    expect(refusedCode(() => validateCallMessage({ ...good, tool: "delete_repo" }, declared))).toBe(
      "TOOL_NOT_DECLARED",
    );
  });

  it("refuses vault references in nested args", () => {
    const bad = { ...good, args: { body: { text: "x {{vault:prod_token}}" } } };
    expect(refusedCode(() => validateCallMessage(bad, declared))).toBe("VAULT_REFERENCE");
  });

  it("refuses malformed messages", () => {
    expect(refusedCode(() => validateCallMessage(null, declared))).toBe("BAD_MESSAGE");
    expect(refusedCode(() => validateCallMessage({ ...good, type: "exec" }, declared))).toBe("BAD_MESSAGE");
    expect(refusedCode(() => validateCallMessage({ ...good, args: [] }, declared))).toBe("BAD_MESSAGE");
    expect(refusedCode(() => validateCallMessage({ ...good, id: "" }, declared))).toBe("BAD_MESSAGE");
    expect(refusedCode(() => validateCallMessage({ ...good, confirmed: true }, declared))).toBe("BAD_MESSAGE");
  });
});

describe("containsVaultReference", () => {
  it("finds the reference anywhere and tolerates spacing", () => {
    expect(containsVaultReference({ a: ["ok", "{{ vault: x }}"] })).toBe(true);
    expect(containsVaultReference({ a: "plain" })).toBe(false);
  });

  it("treats absurdly deep arguments as refused", () => {
    let deep: unknown = "x";
    for (let i = 0; i < 40; i++) deep = { d: deep };
    expect(containsVaultReference(deep)).toBe(true);
  });
});

describe("validateRoute and validateOpenLink", () => {
  it("allows only absolute in-Space routes", () => {
    expect(validateRoute("/orders/42")).toBe("/orders/42");
    expect(refusedCode(() => validateRoute("https://evil.example"))).toBe("BAD_ROUTE");
    expect(refusedCode(() => validateRoute("//evil.example"))).toBe("BAD_ROUTE");
    expect(refusedCode(() => validateRoute("orders"))).toBe("BAD_ROUTE");
    expect(refusedCode(() => validateRoute("/a\\b"))).toBe("BAD_ROUTE");
  });

  it("allows https links only", () => {
    expect(validateOpenLink("https://example.com/a")).toBe("https://example.com/a");
    expect(refusedCode(() => validateOpenLink("http://example.com"))).toBe("BAD_LINK");
    expect(refusedCode(() => validateOpenLink("javascript:alert(1)"))).toBe("BAD_LINK");
  });
});

describe("CallRateLimiter", () => {
  it("allows 60 calls a minute per key, then refuses until the window slides", () => {
    let t = 0;
    const rl = new CallRateLimiter(60, 60_000, () => t);
    for (let i = 0; i < 60; i++) rl.take("viewer:app");
    expect(refusedCode(() => rl.take("viewer:app"))).toBe("RATE_LIMITED");
    rl.take("other:app"); // separate key is unaffected
    t = 60_001;
    expect(() => rl.take("viewer:app")).not.toThrow();
  });
});

describe("BRIDGE_SDK_JS", () => {
  it("parses as JavaScript and exposes the documented surface", () => {
    expect(() => new Function(BRIDGE_SDK_JS)).not.toThrow();
    for (const name of ["call", "route", "openLink"]) {
      expect(BRIDGE_SDK_JS).toContain(`${name}:`);
    }
    expect(BRIDGE_SDK_JS).toContain("event.source !== window.parent");
    expect(BRIDGE_SDK_JS).not.toContain("confirmed");
  });
});
