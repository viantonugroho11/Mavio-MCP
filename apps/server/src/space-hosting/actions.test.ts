import { describe, expect, it } from "vitest";
import { BridgeRefused } from "./bridge.js";
import { BundleRejected } from "./bundle-check.js";
import { type ActionSpec, applyRowFilter, buildActionArgs, parseActions } from "./actions.js";

function badManifest(fn: () => unknown): boolean {
  try {
    fn();
  } catch (e) {
    return e instanceof BundleRejected && e.code === "BAD_MANIFEST";
  }
  return false;
}

function first(raw: unknown): ActionSpec {
  return parseActions([raw])[0] as ActionSpec;
}

function refusal(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    return e instanceof BridgeRefused ? e.code : "OTHER";
  }
  return undefined;
}

const good = {
  name: "list_my_tasks",
  tool: "jira.search_issues",
  params: { project: "string", limit: "number", open: "boolean" },
  fixed: { jql: "status != Done" },
  rowFilter: { column: "assignee_email" },
  columns: ["key", "summary", "assignee_email"],
};

const spec: ActionSpec = first(good);

describe("parseActions", () => {
  it("accepts a good action", () => {
    expect(parseActions([good])).toEqual([
      {
        name: "list_my_tasks",
        tool: "jira.search_issues",
        params: { project: "string", limit: "number", open: "boolean" },
        fixed: { jql: "status != Done" },
        rowFilter: { column: "assignee_email" },
        columns: ["key", "summary", "assignee_email"],
      },
    ]);
  });

  it("accepts an empty list and a bare action", () => {
    expect(parseActions([])).toEqual([]);
    expect(first({ name: "ping", tool: "x.y", params: {}, fixed: {} }).name).toBe("ping");
  });

  it("rejects non-array input", () => {
    expect(badManifest(() => parseActions({}))).toBe(true);
    expect(badManifest(() => parseActions("x"))).toBe(true);
  });

  it("rejects duplicate names", () => {
    expect(badManifest(() => parseActions([good, good]))).toBe(true);
  });

  it("rejects bad names", () => {
    expect(badManifest(() => parseActions([{ ...good, name: "1bad" }]))).toBe(true);
    expect(badManifest(() => parseActions([{ ...good, name: "Bad-Name" }]))).toBe(true);
    expect(badManifest(() => parseActions([{ ...good, name: "a".repeat(65) }]))).toBe(true);
  });

  it("rejects bad tool references", () => {
    expect(badManifest(() => parseActions([{ ...good, tool: "nodot" }]))).toBe(true);
    expect(badManifest(() => parseActions([{ ...good, tool: "../x.y" }]))).toBe(true);
  });

  it("rejects fixed/param name collision", () => {
    expect(badManifest(() => parseActions([{ ...good, fixed: { project: "ENG" } }]))).toBe(true);
  });

  it("rejects unknown param type", () => {
    expect(badManifest(() => parseActions([{ ...good, params: { project: "object" } }]))).toBe(true);
  });

  it("rejects non-string column names", () => {
    expect(badManifest(() => parseActions([{ ...good, rowFilter: { column: 3 } }]))).toBe(true);
    expect(badManifest(() => parseActions([{ ...good, columns: ["ok", 1] }]))).toBe(true);
  });

  it("rejects more than 50 actions, 50 params and 100 fixed keys", () => {
    const many = Array.from({ length: 51 }, (_, i) => ({ name: `a${i}`, tool: "x.y", params: {}, fixed: {} }));
    expect(badManifest(() => parseActions(many))).toBe(true);

    const params = Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`p${i}`, "string"]));
    expect(badManifest(() => parseActions([{ ...good, params, fixed: {} }]))).toBe(true);

    const fixed = Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`f${i}`, 1]));
    expect(badManifest(() => parseActions([{ ...good, params: {}, fixed }]))).toBe(true);
  });
});

describe("buildActionArgs", () => {
  it("passes declared params and merges fixed args", () => {
    expect(buildActionArgs(spec, { project: "ENG", limit: 5 })).toEqual({
      project: "ENG",
      limit: 5,
      jql: "status != Done",
    });
  });

  it("omits missing params instead of failing", () => {
    expect(buildActionArgs(spec, {})).toEqual({ jql: "status != Done" });
  });

  it("rejects unknown keys rather than dropping them", () => {
    expect(refusal(() => buildActionArgs(spec, { project: "ENG", extra: 1 }))).toBe("BAD_MESSAGE");
  });

  it("rejects type mismatches", () => {
    expect(refusal(() => buildActionArgs(spec, { limit: "5" }))).toBe("BAD_MESSAGE");
    expect(refusal(() => buildActionArgs(spec, { open: "yes" }))).toBe("BAD_MESSAGE");
    expect(refusal(() => buildActionArgs(spec, { limit: Number.NaN }))).toBe("BAD_MESSAGE");
  });

  it("does not let the page override fixed args", () => {
    expect(refusal(() => buildActionArgs(spec, { jql: "x" }))).toBe("BAD_MESSAGE");
  });

  it("rejects non-object params", () => {
    expect(refusal(() => buildActionArgs(spec, null))).toBe("BAD_MESSAGE");
    expect(refusal(() => buildActionArgs(spec, ["a"]))).toBe("BAD_MESSAGE");
  });

  it("rejects vault references anywhere in params", () => {
    expect(refusal(() => buildActionArgs(spec, { project: "{{vault: secret}}" }))).toBe("VAULT_REFERENCE");
    expect(refusal(() => buildActionArgs(spec, { project: ["ok", "{{ vault:x }}"] }))).toBe("VAULT_REFERENCE");
  });
});

describe("applyRowFilter", () => {
  const result = {
    total: 3,
    rows: [
      { key: "A-1", summary: "one", assignee_email: "Pat@Example.com", secret: "x" },
      { key: "A-2", summary: "two", assignee_email: "other@example.com", secret: "y" },
      { key: "A-3", summary: "three", assignee_email: "  pat@example.com ", secret: "z" },
    ],
  };

  it("keeps only rows matching the viewer email case-insensitively and projects columns", () => {
    const out = applyRowFilter(spec, result, "PAT@example.com") as { total: number; rows: unknown[] };
    expect(out.total).toBe(3);
    expect(out.rows).toEqual([
      { key: "A-1", summary: "one", assignee_email: "Pat@Example.com" },
      { key: "A-3", summary: "three", assignee_email: "  pat@example.com " },
    ]);
  });

  it("yields zero rows for an empty viewer email", () => {
    expect((applyRowFilter(spec, result, "  ") as { rows: unknown[] }).rows).toEqual([]);
  });

  it("refuses non-tabular results with ROW_FILTER_UNSUPPORTED", () => {
    for (const bad of [null, "str", [1], { rows: "nope" }, { rows: [1] }, {}]) {
      expect(refusal(() => applyRowFilter(spec, bad, "pat@example.com"))).toBe("ROW_FILTER_UNSUPPORTED");
    }
  });

  it("projects columns without a row filter", () => {
    const cols = first({ name: "cols", tool: "x.y", params: {}, fixed: {}, columns: ["key"] });
    expect(applyRowFilter(cols, result, "")).toEqual({
      total: 3,
      rows: [{ key: "A-1" }, { key: "A-2" }, { key: "A-3" }],
    });
  });

  it("returns the result unchanged when neither rowFilter nor columns is set", () => {
    const plain = first({ name: "plain", tool: "x.y", params: {}, fixed: {} });
    expect(applyRowFilter(plain, "anything", "")).toBe("anything");
  });
});
