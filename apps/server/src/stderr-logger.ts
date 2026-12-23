const WINDOW_MS = 60_000;
const LINES_PER_WINDOW = 100;

/** Logs what stdio servers write to stderr, at most 100 lines a minute per server. */
export function stderrLogger(
  log: (line: string) => void = (line) => console.warn(line),
  now: () => number = Date.now,
): (owner: string, line: string) => void {
  const windows = new Map<string, { start: number; lines: number }>();
  return (owner, line) => {
    let w = windows.get(owner);
    if (!w || now() - w.start >= WINDOW_MS) {
      if (w && w.lines > LINES_PER_WINDOW) log(`[stdio ${owner}] ${w.lines - LINES_PER_WINDOW} line(s) not logged`);
      windows.set(owner, (w = { start: now(), lines: 0 }));
    }
    w.lines++;
    // Written by the server: keep control characters out of the log.
    // eslint-disable-next-line no-control-regex
    if (w.lines <= LINES_PER_WINDOW) log(`[stdio ${owner}] ${line.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")}`);
  };
}
