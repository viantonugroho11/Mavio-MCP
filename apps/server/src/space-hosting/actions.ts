/**
 * ADR-034 actions: named server-side wrappers a delegated Space page calls
 * instead of a raw tool. The page may only set declared params; server-set
 * `fixed` args always win; results can be narrowed to the viewer's rows and
 * a column allowlist. Pure logic, fail closed.
 */
import { BridgeRefused, containsVaultReference } from "./bridge.js";
import { BundleRejected } from "./bundle-check.js";

export type ParamType = "string" | "number" | "boolean";

export interface ActionSpec {
  name: string;
  tool: string;
  params: Record<string, ParamType>;
  fixed: Record<string, unknown>;
  rowFilter?: { column: string };
  columns?: string[];
}

export const MAX_ACTIONS = 50;
export const MAX_ACTION_PARAMS = 50;
export const MAX_ACTION_FIXED = 100;

const ACTION_NAME = /^[a-z][a-z0-9_]{0,63}$/;
const TOOL_REF = /^[a-z0-9_-]+\.[A-Za-z0-9_.-]+$/;
const PARAM_TYPES: ReadonlySet<string> = new Set(["string", "number", "boolean"]);

function bad(message: string): never {
  throw new BundleRejected("BAD_MANIFEST", message);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/** Validates the manifest `actions` array. Throws BundleRejected BAD_MANIFEST. */
export function parseActions(raw: unknown): ActionSpec[] {
  if (!Array.isArray(raw)) bad("manifest.actions must be an array");
  if (raw.length > MAX_ACTIONS) bad(`at most ${MAX_ACTIONS} actions`);

  const names = new Set<string>();
  const out: ActionSpec[] = [];
  for (const item of raw as unknown[]) {
    if (!isPlainObject(item)) bad("each action must be an object");
    const a = item;

    if (typeof a.name !== "string" || !ACTION_NAME.test(a.name)) bad(`invalid action name: ${String(a.name)}`);
    if (names.has(a.name)) bad(`duplicate action name: ${a.name}`);
    names.add(a.name);

    if (typeof a.tool !== "string" || !TOOL_REF.test(a.tool)) bad(`invalid tool reference: ${String(a.tool)}`);

    if (!isPlainObject(a.params)) bad(`action ${a.name}: params must be an object`);
    const paramEntries = Object.entries(a.params);
    if (paramEntries.length > MAX_ACTION_PARAMS) bad(`action ${a.name}: at most ${MAX_ACTION_PARAMS} params`);
    const params: Record<string, ParamType> = {};
    for (const [pname, ptype] of paramEntries) {
      if (typeof ptype !== "string" || !PARAM_TYPES.has(ptype)) {
        bad(`action ${a.name}: unknown param type for ${pname}`);
      }
      params[pname] = ptype as ParamType;
    }

    if (!isPlainObject(a.fixed)) bad(`action ${a.name}: fixed must be an object`);
    const fixedKeys = Object.keys(a.fixed);
    if (fixedKeys.length > MAX_ACTION_FIXED) bad(`action ${a.name}: at most ${MAX_ACTION_FIXED} fixed keys`);
    for (const k of fixedKeys) {
      if (Object.prototype.hasOwnProperty.call(params, k)) {
        bad(`action ${a.name}: ${k} is both a param and fixed`);
      }
    }

    const spec: ActionSpec = { name: a.name, tool: a.tool, params, fixed: { ...a.fixed } };

    if (a.rowFilter !== undefined) {
      if (!isPlainObject(a.rowFilter) || typeof a.rowFilter.column !== "string") {
        bad(`action ${a.name}: rowFilter.column must be a string`);
      }
      spec.rowFilter = { column: a.rowFilter.column as string };
    }
    if (a.columns !== undefined) {
      if (!Array.isArray(a.columns) || !a.columns.every((c) => typeof c === "string")) {
        bad(`action ${a.name}: columns must be an array of strings`);
      }
      spec.columns = [...(a.columns as string[])];
    }
    out.push(spec);
  }
  return out;
}

/**
 * Builds the tool arguments for an action from page-supplied params. Unknown
 * keys and type mismatches are refused, never dropped. Fixed args win.
 */
export function buildActionArgs(spec: ActionSpec, params: unknown): Record<string, unknown> {
  if (!isPlainObject(params)) throw new BridgeRefused("BAD_MESSAGE", "params must be an object");
  if (containsVaultReference(params)) {
    throw new BridgeRefused("VAULT_REFERENCE", "vault references are not allowed in action params");
  }
  for (const [key, value] of Object.entries(params)) {
    if (!Object.prototype.hasOwnProperty.call(spec.params, key)) {
      throw new BridgeRefused("BAD_MESSAGE", `param not declared by action ${spec.name}: ${key}`);
    }
    const want = spec.params[key];
    const ok =
      want === "number" ? typeof value === "number" && Number.isFinite(value) : typeof value === want;
    if (!ok) throw new BridgeRefused("BAD_MESSAGE", `param ${key} must be ${want}`);
  }
  return { ...params, ...spec.fixed };
}

/**
 * Narrows an action result to the viewer's rows and allowed columns. Fails
 * closed: a spec with rowFilter or columns never returns a non-tabular result.
 */
export function applyRowFilter(spec: ActionSpec, result: unknown, viewerEmail: string): unknown {
  if (!spec.rowFilter && !spec.columns) return result;

  if (!isPlainObject(result) || !Array.isArray(result.rows) || !result.rows.every(isPlainObject)) {
    throw new BridgeRefused(
      // Not in BridgeRefusalCode yet; adding it there is a change to bridge.ts.
      "ROW_FILTER_UNSUPPORTED" as ConstructorParameters<typeof BridgeRefused>[0],
      `action ${spec.name} returned a non-tabular result`,
    );
  }
  const rows = result.rows as Record<string, unknown>[];

  let kept = rows;
  if (spec.rowFilter) {
    const column = spec.rowFilter.column;
    const viewer = viewerEmail.trim().toLowerCase();
    kept = viewer
      ? rows.filter((row) => {
          const cell = row[column];
          if (cell === undefined || cell === null) return false;
          return String(cell).trim().toLowerCase() === viewer;
        })
      : [];
  }

  if (spec.columns) {
    const cols = spec.columns;
    kept = kept.map((row) => {
      const projected: Record<string, unknown> = {};
      for (const c of cols) {
        if (Object.prototype.hasOwnProperty.call(row, c)) projected[c] = row[c];
      }
      return projected;
    });
  }

  return { ...result, rows: kept };
}
