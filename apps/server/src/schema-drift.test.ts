import { describe, expect, it } from "vitest";
import { diffAgainstSchema } from "./schema-drift.js";

const user = {
  type: "object",
  required: ["id", "name"],
  properties: { id: { type: "integer" }, name: { type: "string" }, tags: { type: "array", items: { type: "string" } } },
};

describe("diffAgainstSchema", () => {
  it("accepts a matching value and extra fields", () => {
    expect(diffAgainstSchema(user, { id: 1, name: "a", tags: ["x"], extra: true })).toBeNull();
  });

  it("reports a renamed required field with the likely replacement", () => {
    expect(diffAgainstSchema(user, { id: 1, fullName: "a" })).toEqual({ missing: ["$.name"], typeChanged: [], undeclared: ["$.fullName"] });
  });

  it("reports type changes, once per path in a list", () => {
    const diff = diffAgainstSchema({ type: "array", items: user }, [{ id: "1", name: "a" }, { id: "2", name: "b" }]);
    expect(diff?.typeChanged).toEqual([{ path: "$[].id", expected: "integer", actual: "string" }]);
  });

  it("follows $defs, including recursive ones", () => {
    const schema = { $ref: "#/$defs/Node", $defs: { Node: { type: "object", required: ["v"], properties: { v: { type: "number" }, next: { $ref: "#/$defs/Node" } } } } };
    expect(diffAgainstSchema(schema, { v: 1, next: { v: 2 } })).toBeNull();
    expect(diffAgainstSchema(schema, { v: 1, next: {} })?.missing).toEqual(["$.next.v"]);
  });

  it("handles nullable, type lists, oneOf and allOf", () => {
    expect(diffAgainstSchema({ type: "string", nullable: true }, null)).toBeNull();
    expect(diffAgainstSchema({ type: ["string", "null"] }, null)).toBeNull();
    const either = { oneOf: [{ type: "string" }, user] };
    expect(diffAgainstSchema(either, "x")).toBeNull();
    expect(diffAgainstSchema(either, 5)?.typeChanged).toHaveLength(1);
    expect(diffAgainstSchema({ allOf: [user, { type: "object", required: ["age"] }] }, { id: 1, name: "a" })?.missing).toEqual(["$.age"]);
  });

  it("accepts anything where the reference cannot be resolved", () => {
    expect(diffAgainstSchema({ $ref: "#/$defs/Gone" }, 1)).toBeNull();
  });
});
