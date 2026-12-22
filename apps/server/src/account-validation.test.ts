import { describe, expect, it } from "vitest";
import { BadRequestException } from "@nestjs/common";
import { redactOverrides, restoreMaskedSecrets, validateAccountLabel, validateOverrides } from "./account-validation.js";

describe("validateAccountLabel", () => {
  it("accepts slugs", () => {
    expect(validateAccountLabel("prod")).toBe("prod");
    expect(validateAccountLabel("staging-eu_2")).toBe("staging-eu_2");
  });
  it("rejects dots, @, uppercase, empty and leading dash", () => {
    for (const bad of ["a.b", "a@b", "Prod", "", "-x", 5, "x".repeat(64)]) {
      expect(() => validateAccountLabel(bad)).toThrow(BadRequestException);
    }
  });
});

describe("validateOverrides", () => {
  it("returns {} for missing input", () => {
    expect(validateOverrides(undefined, "http")).toEqual({});
  });
  it("allows url and headers for http, rejects stdio keys", () => {
    expect(validateOverrides({ url: "https://g.example.com", headers: { A: "b" } }, "http")).toEqual({
      url: "https://g.example.com",
      headers: { A: "b" },
    });
    expect(() => validateOverrides({ command: "node" }, "http")).toThrow(/not allowed/);
  });
  it("allows command, args, env for stdio, rejects url", () => {
    expect(validateOverrides({ command: "node", args: ["x"], env: { K: "v" } }, "stdio")).toEqual({
      command: "node",
      args: ["x"],
      env: { K: "v" },
    });
    expect(() => validateOverrides({ url: "https://x.example" }, "stdio")).toThrow(/not allowed/);
  });
  it("rejects non-http URLs and bad value types", () => {
    expect(() => validateOverrides({ url: "file:///etc/passwd" }, "http")).toThrow(/http\(s\) URL/);
    expect(() => validateOverrides({ headers: { A: 1 } }, "http")).toThrow(/string values/);
    expect(() => validateOverrides(["x"], "http")).toThrow(/must be an object/);
  });
  it("rejects unknown transport types entirely", () => {
    expect(() => validateOverrides({ url: "https://x.example" }, "weird")).toThrow(/not allowed/);
  });
});

describe("redactOverrides", () => {
  it("masks header and env values, keeps keys and url", () => {
    expect(
      redactOverrides({ url: "https://g", headers: { Authorization: "Bearer s" }, env: { TOKEN: "t" } }),
    ).toEqual({ url: "https://g", headers: { Authorization: "***" }, env: { TOKEN: "***" } });
  });
});

describe("restoreMaskedSecrets", () => {
  it("keeps stored values for masked keys and applies real new values", () => {
    const existing = { headers: { Authorization: "Bearer real", X: "old" }, env: { TOKEN: "t" } };
    const input = { headers: { Authorization: "***", X: "new" }, env: { TOKEN: "***", NEW: "n" } };
    expect(restoreMaskedSecrets(input, existing)).toEqual({
      headers: { Authorization: "Bearer real", X: "new" },
      env: { TOKEN: "t", NEW: "n" },
    });
  });
  it("leaves a literal mask alone when there is nothing stored for that key", () => {
    expect(restoreMaskedSecrets({ headers: { A: "***" } }, {})).toEqual({ headers: { A: "***" } });
  });
});
