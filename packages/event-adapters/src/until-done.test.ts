import { describe, expect, it, vi } from "vitest";
import type { Verdict } from "./types.js";
import { untilDone } from "./until-done.js";

const opts = (signal: AbortSignal, beat = vi.fn()) => ({ signal, beat, beatMs: 10, baseMs: 5, maxMs: 10 });

describe("untilDone", () => {
  it("tries again until the message is done", async () => {
    const verdicts: Verdict[] = ["retry", "retry", "done"];
    const handle = vi.fn(async () => verdicts.shift()!);
    expect(await untilDone(handle, opts(new AbortController().signal))).toBe(true);
    expect(handle).toHaveBeenCalledTimes(3);
  });

  it("keeps the broker informed during a slow message, and survives a failing beat", async () => {
    const beat = vi.fn(async () => Promise.reject(new Error("away")));
    await untilDone(() => new Promise((r) => setTimeout(() => r("done"), 50)), opts(new AbortController().signal, beat));
    expect(beat.mock.calls.length).toBeGreaterThan(1);
  });

  it("gives up while waiting when stopped, but lets a running message finish", async () => {
    const stop = new AbortController();
    const waiting = untilDone(async () => "retry", { ...opts(stop.signal), baseMs: 60_000 });
    const running = untilDone(() => new Promise((r) => setTimeout(() => r("done"), 30)), opts(stop.signal));
    setTimeout(() => stop.abort(), 5);
    expect(await waiting).toBe(false);
    expect(await running).toBe(true);
  });
});
