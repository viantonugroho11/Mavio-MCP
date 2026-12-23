import type { Verdict } from "./types.js";

export interface UntilDoneOptions {
  signal: AbortSignal;
  /** Tells the broker that the message is still being worked on. */
  beat: () => unknown;
  beatMs: number;
  baseMs?: number;
  maxMs?: number;
}

/** Handles one message until it is done. False when stopped first: the message is not dealt with. */
export async function untilDone(handle: () => Promise<Verdict>, opts: UntilDoneOptions): Promise<boolean> {
  const beat = setInterval(() => {
    // A broker that is away is reported by the client itself.
    void (async () => opts.beat())().catch(() => undefined);
  }, opts.beatMs);
  try {
    for (let wait = opts.baseMs ?? 1_000; ; wait = Math.min(wait * 2, opts.maxMs ?? 30_000)) {
      if (opts.signal.aborted) return false;
      if ((await handle()) === "done") return true;
      await sleep(wait, opts.signal);
    }
  } finally {
    clearInterval(beat);
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });
}
