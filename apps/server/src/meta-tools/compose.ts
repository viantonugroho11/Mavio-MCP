/**
 * ADR-029 compose references: `{{step:<ref_id>.<path>}}`. A reference that is the
 * whole string keeps the value's type; one inside a longer string is inserted as
 * text. Resolution is a single pass, so text that comes back from a tool is
 * never read as a reference itself.
 */
export class BadRefError extends Error {}

const REF_RE = /\{\{step:([A-Za-z0-9_-]+)((?:\.[^.{}\s]+)*)\}\}/g;
const WHOLE_REF_RE = /^\{\{step:([A-Za-z0-9_-]+)((?:\.[^.{}\s]+)*)\}\}$/;
const MAX_DEPTH = 32;

/** Returns why a template cannot be resolved, or null. Paths are checked later. */
export function checkRefs(template: unknown, known: ReadonlySet<string>): string | null {
  let problem: string | null = null;
  const check = (s: string): string => {
    for (const m of s.matchAll(REF_RE)) {
      if (!known.has(m[1]!)) problem ??= `${m[0]}: no earlier step "${m[1]}"`;
    }
    if (s.replace(REF_RE, "").includes("{{step:")) problem ??= `malformed reference in "${s.slice(0, 120)}"`;
    return s;
  };
  try {
    mapStrings(template, check);
  } catch (err) {
    if (err instanceof BadRefError) return err.message;
    throw err;
  }
  return problem;
}

export function resolveRefs(template: unknown, results: ReadonlyMap<string, unknown>): unknown {
  return mapStrings(template, (s) => {
    const whole = WHOLE_REF_RE.exec(s);
    if (whole) return lookup(whole[0], whole[1]!, whole[2]!, results);
    return s.replace(REF_RE, (ref: string, id: string, path: string) => {
      const value = lookup(ref, id, path, results);
      return typeof value === "string" ? value : JSON.stringify(value);
    });
  });
}

function lookup(ref: string, id: string, path: string, results: ReadonlyMap<string, unknown>): unknown {
  if (!results.has(id)) throw new BadRefError(`${ref}: no earlier step "${id}"`);
  let value = results.get(id);
  for (const key of path.split(".").slice(1)) {
    const ok = Array.isArray(value)
      ? /^\d+$/.test(key) && Number(key) < value.length
      : typeof value === "object" && value !== null && Object.hasOwn(value, key);
    if (!ok) throw new BadRefError(`${ref}: "${key}" is not in the result`);
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

function mapStrings(node: unknown, fn: (s: string) => unknown, depth = 0): unknown {
  if (typeof node === "string") return fn(node);
  if (typeof node !== "object" || node === null) return node;
  if (depth > MAX_DEPTH) throw new BadRefError("template is nested too deeply");
  if (Array.isArray(node)) return node.map((n) => mapStrings(n, fn, depth + 1));
  return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, mapStrings(v, fn, depth + 1)]));
}
