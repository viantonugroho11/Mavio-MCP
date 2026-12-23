import { describe, expect, it, vi } from "vitest";
import type { MCPFrame } from "@mavio/core";
import { MetaToolArgumentError } from "./discovery.js";
import { parseExecuteArgs, runExecutions, type CallStep } from "./execute.js";

const ok = (v: unknown): MCPFrame => ({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify(v) }], isError: false } });
const fail = (code: number, message = "m"): MCPFrame => ({ jsonrpc: "2.0", id: 1, error: { code, message } });
const run = (args: Record<string, unknown>, call: CallStep, max = 60_000): Promise<any> => runExecutions(parseExecuteArgs(args), call, max);

describe("argument checks", () => {
  it.each([
    [{}, /executions/],
    [{ executions: [] }, /1 to 16/],
    [{ executions: Array(17).fill({ tool: "a.b" }) }, /1 to 16/],
    [{ executions: Array(9).fill({ tool: "a.b" }), compose: true }, /1 to 8/],
    [{ executions: [{ tool: "a.b" }], compose: true }, /ref_id is required/],
    [{ executions: [{ tool: "a.b", ref_id: "x" }, { tool: "a.b", ref_id: "x" }] }, /used twice/],
    [{ executions: [{ tool: "a.b", args: [] }] }, /args must be an object/],
    [{ executions: [{ tool: "a.b" }], return: 1 }, /needs compose/],
    [{ executions: [{ tool: "a.b", arguments: {} }] }, /unknown field/],
  ])("rejects %j", (args, message) => {
    expect(() => parseExecuteArgs(args)).toThrow(MetaToolArgumentError);
    expect(() => parseExecuteArgs(args)).toThrow(message);
  });
});

describe("batch", () => {
  it("keeps input order, runs at most 8 at once, and isolates failures", async () => {
    let active = 0;
    let peak = 0;
    const call: CallStep = async (_t, args) => {
      peak = Math.max(peak, ++active);
      await new Promise((r) => setTimeout(r, (args.n as number) % 3));
      active--;
      if (args.n === 2) return fail(-32003, "no");
      if (args.n === 3) throw new Error("secret detail");
      return ok(args.n);
    };
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { results } = await run({ executions: Array.from({ length: 16 }, (_, n) => ({ tool: "a.b", args: { n } })) }, call);
    expect(peak).toBe(8);
    expect(results).toHaveLength(16);
    expect(results[15]).toEqual({ result: 15 });
    expect(results[2]).toMatchObject({ error: "FORBIDDEN", message: "no" });
    expect(results[3]).toEqual({ error: "INTERNAL_ERROR", tool: "a.b" });
  });

  it("cuts a large result without losing its neighbours", async () => {
    const { results } = await run({ executions: [{ tool: "a.big" }, { tool: "a.small" }] }, async (t) => ok(t === "a.big" ? "x".repeat(5000) : "s"), 1000);
    expect(results[0]).toMatchObject({ truncated: true });
    expect(results[0].result.length).toBeLessThan(700);
    expect(results[1]).toEqual({ result: "s" });
  });
});

describe("compose", () => {
  it("passes typed and embedded references and returns only the template", async () => {
    const calls: unknown[] = [];
    const call: CallStep = async (tool, args) => {
      calls.push(args);
      return ok(tool === "a.find" ? { items: [{ id: 7, tags: ["x"] }] } : { done: true });
    };
    const out = await run(
      {
        compose: true,
        executions: [
          { tool: "a.find", ref_id: "f" },
          { tool: "a.edit", ref_id: "e", args: { id: "{{step:f.items.0.id}}", note: "item {{step:f.items.0.id}} {{step:f.items.0.tags}}" } },
        ],
        return: { id: "{{step:f.items.0.id}}", ok: "{{step:e.done}}" },
      },
      call,
    );
    expect(calls[1]).toEqual({ id: 7, note: 'item 7 ["x"]' });
    expect(out).toEqual({ result: { id: 7, ok: true } });
  });

  it.each(["{{step:later.id}}", "{{step:f items}}", "{{step:}}"])("runs nothing when a reference is bad: %s", async (ref) => {
    const call = vi.fn(async () => ok(1));
    const out = await run({ compose: true, executions: [{ tool: "a.b", ref_id: "f" }, { tool: "a.c", ref_id: "g", args: { x: ref } }] }, call);
    expect(out).toMatchObject({ error: "BAD_REF", step: "g", completed: [] });
    expect(call).not.toHaveBeenCalled();
  });

  it("does not read inherited properties", async () => {
    const out = await run({ compose: true, executions: [{ tool: "a.b", ref_id: "f" }], return: "{{step:f.constructor}}" }, async () => ok({}));
    expect(out).toMatchObject({ error: "BAD_REF", completed: ["f"] });
  });

  it("does not resolve references that come back from a tool", async () => {
    const calls: unknown[] = [];
    await run(
      { compose: true, executions: [{ tool: "a.b", ref_id: "f" }, { tool: "a.c", ref_id: "g", args: { x: "{{step:f.t}}", y: "-{{step:f.t}}" } }] },
      async (_t, args) => (calls.push(args), ok({ t: "{{step:f.secret}}", secret: "s" })),
    );
    expect(calls[1]).toEqual({ x: "{{step:f.secret}}", y: "-{{step:f.secret}}" });
  });

  it("stops at the first failure and says what already ran", async () => {
    const call = vi.fn(async (t: string) => (t === "a.c" ? fail(-32029, "limit") : ok(1)));
    const out = await run({ compose: true, executions: ["a.b", "a.c", "a.d"].map((tool, i) => ({ tool, ref_id: `s${i}` })) }, call);
    expect(out).toMatchObject({ error: "SESSION_LIMIT", step: "s1", completed: ["s0"] });
    expect(call).toHaveBeenCalledTimes(2);
  });
});
