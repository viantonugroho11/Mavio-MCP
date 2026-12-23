import { randomUUID } from "node:crypto";
import type { MCPFrame } from "@mavio/core";
import { SESSION_LIMIT_ERROR_CODE } from "../mcp-session.store.js";
import { capResultText } from "../result-cap.js";
import { toolPayload } from "../tool-payload.js";
import { MetaToolArgumentError } from "./discovery.js";
import { BadRefError, checkRefs, resolveRefs } from "./compose.js";

/** ADR-029 items 5 and 6: run several tools in one request. */
export const MAX_BATCH_EXECUTIONS = 16;
export const MAX_COMPOSE_STEPS = 8;
const BATCH_CONCURRENCY = 8;
const REF_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export const EXECUTE_TOOL = {
  name: "mavio_execute_tools",
  description:
    "Run one or more tools by the names mavio_search_tools returned (serverId.toolName). " +
    `Batch (default): up to ${MAX_BATCH_EXECUTIONS} independent calls run in parallel; results keep the input order and one failure does not stop the others. ` +
    `Compose (compose=true): up to ${MAX_COMPOSE_STEPS} steps run in order, each with a ref_id. A step's args can use an earlier result as "{{step:<ref_id>.<path>}}", ` +
    'for example "{{step:find.items.0.id}}". The first failing step ends the run, and only `return` (or the last result) comes back. ' +
    "A failed tool is reported as an `error` field inside a successful response: always check for it.",
  inputSchema: {
    type: "object",
    properties: {
      executions: {
        type: "array",
        minItems: 1,
        maxItems: MAX_BATCH_EXECUTIONS,
        items: {
          type: "object",
          properties: {
            tool: { type: "string", minLength: 1, description: "Tool name, serverId.toolName" },
            args: { type: "object", description: "Tool arguments" },
            ref_id: { type: "string", pattern: REF_ID_RE.source, description: "Name for this step. Required when compose is true" },
          },
          required: ["tool"],
          additionalProperties: false,
        },
      },
      compose: { type: "boolean", default: false },
      return: { description: "Compose only: template for the final result, may contain {{step:...}} references" },
    },
    required: ["executions"],
    additionalProperties: false,
  },
} as const;

export interface Execution {
  tool: string;
  args: Record<string, unknown>;
  refId?: string;
}

export interface ExecuteRequest {
  executions: Execution[];
  compose: boolean;
  returnTemplate?: unknown;
}

/** Identifies the steps of one mavio_execute_tools call in audit rows and traces. */
export interface MetaRun {
  id: string;
  step: number;
}

/** Runs one tool through the router's normal checks, without the result cap. */
export type CallStep = (tool: string, args: Record<string, unknown>, run: MetaRun) => Promise<MCPFrame>;

export function parseExecuteArgs(args: Record<string, unknown>): ExecuteRequest {
  const extra = Object.keys(args).filter((k) => !["executions", "compose", "return"].includes(k));
  if (extra.length > 0) throw new MetaToolArgumentError(`unknown argument(s): ${extra.join(", ")}`);
  if (args.compose !== undefined && typeof args.compose !== "boolean") throw new MetaToolArgumentError("compose must be a boolean");
  const compose = args.compose === true;
  if (args.return !== undefined && !compose) throw new MetaToolArgumentError("return needs compose=true");

  const max = compose ? MAX_COMPOSE_STEPS : MAX_BATCH_EXECUTIONS;
  if (!Array.isArray(args.executions) || args.executions.length < 1 || args.executions.length > max) {
    throw new MetaToolArgumentError(`executions must be an array of 1 to ${max} items${compose ? " in compose mode" : ""}`);
  }
  const seen = new Set<string>();
  const executions = args.executions.map((raw: unknown, i): Execution => {
    const at = `executions[${i}]`;
    if (!isObject(raw)) throw new MetaToolArgumentError(`${at} must be an object`);
    const unknown = Object.keys(raw).filter((k) => !["tool", "args", "ref_id"].includes(k));
    if (unknown.length > 0) throw new MetaToolArgumentError(`${at} has unknown field(s): ${unknown.join(", ")}`);
    if (typeof raw.tool !== "string" || raw.tool === "") throw new MetaToolArgumentError(`${at}.tool must be a non-empty string`);
    if (raw.args !== undefined && !isObject(raw.args)) throw new MetaToolArgumentError(`${at}.args must be an object`);
    if (raw.ref_id === undefined) {
      if (compose) throw new MetaToolArgumentError(`${at}.ref_id is required in compose mode`);
    } else {
      if (typeof raw.ref_id !== "string" || !REF_ID_RE.test(raw.ref_id)) {
        throw new MetaToolArgumentError(`${at}.ref_id must match ${REF_ID_RE.source}`);
      }
      if (seen.has(raw.ref_id)) throw new MetaToolArgumentError(`${at}.ref_id "${raw.ref_id}" is used twice`);
      seen.add(raw.ref_id);
    }
    return { tool: raw.tool, args: raw.args ?? {}, refId: raw.ref_id as string | undefined };
  });
  return { executions, compose, returnTemplate: args.return };
}

export async function runExecutions(req: ExecuteRequest, call: CallStep, maxResultChars: number): Promise<unknown> {
  return req.compose ? runCompose(req, call) : runBatch(req, call, maxResultChars);
}

async function runBatch(req: ExecuteRequest, call: CallStep, maxResultChars: number): Promise<unknown> {
  const runId = randomUUID();
  const results: unknown[] = Array.from({ length: req.executions.length });
  // Share the budget, so one large result cannot push the others out.
  const budget = Math.floor(maxResultChars / req.executions.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < req.executions.length) {
      const i = next++;
      const { tool, args, refId } = req.executions[i]!;
      const outcome = await runStep(call, tool, args, { id: runId, step: i });
      results[i] = { ...(refId ? { ref_id: refId } : {}), ...fitBudget(outcome, budget) };
    }
  };
  await Promise.all(Array.from({ length: Math.min(BATCH_CONCURRENCY, req.executions.length) }, worker));
  return { results };
}

async function runCompose(req: ExecuteRequest, call: CallStep): Promise<unknown> {
  // Check every reference first: a typo in step 3 must not leave steps 1 and 2 done.
  const known = new Set<string>();
  for (const step of req.executions) {
    const bad = checkRefs(step.args, known);
    if (bad) return { error: "BAD_REF", step: step.refId, message: bad, completed: [] };
    known.add(step.refId!);
  }
  const badReturn = checkRefs(req.returnTemplate, known);
  if (badReturn) return { error: "BAD_REF", step: "return", message: badReturn, completed: [] };

  const runId = randomUUID();
  const done = new Map<string, unknown>();
  let last: unknown = null;
  for (const [i, step] of req.executions.entries()) {
    let args: Record<string, unknown>;
    try {
      args = resolveRefs(step.args, done) as Record<string, unknown>;
    } catch (err) {
      if (err instanceof BadRefError) return { error: "BAD_REF", step: step.refId, message: err.message, completed: [...done.keys()] };
      throw err;
    }
    const outcome = await runStep(call, step.tool, args, { id: runId, step: i });
    if ("error" in outcome) return { ...outcome, step: step.refId, completed: [...done.keys()] };
    last = outcome.result;
    done.set(step.refId!, last);
  }
  if (req.returnTemplate === undefined) return { result: last };
  try {
    return { result: resolveRefs(req.returnTemplate, done) };
  } catch (err) {
    if (err instanceof BadRefError) return { error: "BAD_REF", step: "return", message: err.message, completed: [...done.keys()] };
    throw err;
  }
}

type StepOutcome = { result: unknown } | ({ error: string } & Record<string, unknown>);

async function runStep(call: CallStep, tool: string, args: Record<string, unknown>, run: MetaRun): Promise<StepOutcome> {
  try {
    return toOutcome(await call(tool, args, run), tool);
  } catch (err) {
    // One broken step must not lose the results of the others.
    console.error(`[meta-tools] ${tool} failed: ${err instanceof Error ? err.message : String(err)}`);
    return { error: "INTERNAL_ERROR", tool };
  }
}

const ERROR_NAMES: Record<number, string> = {
  [-32001]: "TOOL_NOT_FOUND",
  [-32002]: "NOT_AVAILABLE",
  [-32003]: "FORBIDDEN",
  [-32010]: "UPSTREAM_UNAVAILABLE",
  [-32011]: "RATE_LIMITED",
  [-32020]: "NOT_CONNECTED",
  [-32021]: "NOT_CONNECTED",
  [-32602]: "INVALID_ARGUMENTS",
  [SESSION_LIMIT_ERROR_CODE]: "SESSION_LIMIT",
};

function toOutcome(frame: MCPFrame, tool: string): StepOutcome {
  if (frame.error) {
    const { code, message, data } = frame.error;
    return { error: ERROR_NAMES[code] ?? "UPSTREAM_ERROR", tool, code, message, ...(isObject(data) ? { details: data } : {}) };
  }
  const payload = toolPayload(frame.result);
  if ((frame.result as { isError?: boolean } | undefined)?.isError) return { error: "TOOL_ERROR", tool, details: payload };
  return { result: payload };
}

function fitBudget(outcome: StepOutcome, budget: number): Record<string, unknown> {
  const key = "result" in outcome ? "result" : "details";
  const value = (outcome as Record<string, unknown>)[key];
  if (value === undefined) return outcome;
  const capped = capResultText(typeof value === "string" ? value : JSON.stringify(value), budget);
  return capped.truncated ? { ...outcome, [key]: capped.text, truncated: true } : outcome;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
