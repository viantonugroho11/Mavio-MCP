/**
 * ADR-020 schema drift: does a live response still match the output schema that
 * was recorded when the server was imported? This reports what changed rather
 * than validating strictly, so extra fields alone are never drift.
 */
export interface SchemaDiff extends Record<string, unknown> {
  /** Required by the schema, absent from the response. */
  missing: string[];
  typeChanged: Array<{ path: string; expected: string; actual: string }>;
  /** Fields the schema does not name. Only a hint for finding renames. */
  undeclared: string[];
}

type Schema = Record<string, unknown>;

const MAX_FINDINGS = 50;
const MAX_DEPTH = 16;
const MAX_ITEMS = 20;

export function diffAgainstSchema(schema: Schema, value: unknown): SchemaDiff | null {
  const diff: SchemaDiff = { missing: [], typeChanged: [], undeclared: [] };
  walk(schema, value, "$", { root: schema, diff, seen: new Set() }, 0);
  return hasDrift(diff) ? diff : null;
}

interface Context {
  root: Schema;
  diff: SchemaDiff;
  /** One finding per path, so a list of 20 bad items reports once. */
  seen: Set<string>;
}

function hasDrift(d: SchemaDiff): boolean {
  return d.missing.length > 0 || d.typeChanged.length > 0;
}

function walk(raw: unknown, value: unknown, path: string, ctx: Context, depth: number): void {
  if (depth > MAX_DEPTH) return;
  const schema = resolve(raw, ctx.root);
  if (!schema) return;

  for (const part of asArray(schema.allOf)) walk(part, value, path, ctx, depth + 1);
  for (const key of ["anyOf", "oneOf"] as const) {
    const branches = asArray(schema[key]);
    if (branches.length === 0) continue;
    const matches = branches.some((b) => {
      const probe: Context = { root: ctx.root, seen: new Set(), diff: { missing: [], typeChanged: [], undeclared: [] } };
      walk(b, value, path, probe, depth + 1);
      return !hasDrift(probe.diff);
    });
    if (!matches) typeChanged(ctx, path, `one of ${branches.length} schemas`, typeOf(value));
  }

  const expected = expectedTypes(schema);
  if (expected.length > 0 && !expected.some((t) => matchesType(t, value))) {
    typeChanged(ctx, path, expected.join(" | "), typeOf(value));
    return;
  }

  if (Array.isArray(value)) {
    if (schema.items) for (const item of value.slice(0, MAX_ITEMS)) walk(schema.items, item, `${path}[]`, ctx, depth + 1);
    return;
  }
  if (!isObject(value)) return;

  const properties = isObject(schema.properties) ? schema.properties : {};
  for (const name of asArray(schema.required)) {
    if (typeof name === "string" && !Object.hasOwn(value, name)) report(ctx, ctx.diff.missing, `${path}.${name}`);
  }
  for (const [name, child] of Object.entries(value)) {
    if (Object.hasOwn(properties, name)) walk(properties[name], child, `${path}.${name}`, ctx, depth + 1);
    else if (Object.keys(properties).length > 0) report(ctx, ctx.diff.undeclared, `${path}.${name}`);
  }
}

/** Follows local references; an unresolvable one accepts anything. */
function resolve(raw: unknown, root: Schema): Schema | undefined {
  let node = raw;
  for (let hops = 0; hops < 16; hops++) {
    if (!isObject(node)) return undefined;
    const ref = node.$ref;
    if (typeof ref !== "string") return node;
    if (!ref.startsWith("#/")) return undefined;
    node = ref
      .slice(2)
      .split("/")
      .map((s) => s.replace(/~1/g, "/").replace(/~0/g, "~"))
      .reduce<unknown>((n, key) => (isObject(n) && Object.hasOwn(n, key) ? n[key] : undefined), root);
  }
  return undefined;
}

function expectedTypes(schema: Schema): string[] {
  const types = (Array.isArray(schema.type) ? schema.type : [schema.type]).filter((t): t is string => typeof t === "string");
  if (types.length > 0 && schema.nullable === true) types.push("null"); // OpenAPI 3.0
  return types;
}

function matchesType(type: string, value: unknown): boolean {
  switch (type) {
    case "null":
      return value === null;
    case "array":
      return Array.isArray(value);
    case "object":
      return isObject(value);
    case "integer":
      return Number.isInteger(value);
    case "number":
    case "string":
    case "boolean":
      return typeof value === type;
    default:
      return true;
  }
}

function typeOf(value: unknown): string {
  if (value === null) return "null";
  return Array.isArray(value) ? "array" : typeof value;
}

function typeChanged(ctx: Context, path: string, expected: string, actual: string): void {
  const key = `type:${path}`;
  if (ctx.seen.has(key) || ctx.diff.typeChanged.length >= MAX_FINDINGS) return;
  ctx.seen.add(key);
  ctx.diff.typeChanged.push({ path, expected, actual });
}

function report(ctx: Context, list: string[], path: string): void {
  if (!list.includes(path) && list.length < MAX_FINDINGS) list.push(path);
}

function asArray(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
