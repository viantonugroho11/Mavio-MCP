import type { CallOutcome, InterceptedCall } from "@mavio/sdk";

/** Messages between the server and a plugin process, sent over Node IPC as JSON. */
export type ToPlugin =
  | { t: "activate"; entry: string; mavioApi: string; config: Record<string, unknown> }
  | { t: "importer"; id: number; name: string; input: unknown }
  | { t: "middleware"; id: number; name: string; call: InterceptedCall }
  | { t: "next"; id: number; outcome: CallOutcome }
  | { t: "next-failed"; id: number; error: string }
  | { t: "deactivate" };

export type FromPlugin =
  | { t: "ready"; importers: string[]; middleware: string[] }
  | { t: "failed"; error: string }
  | { t: "result"; id: number; value: unknown }
  | { t: "error"; id: number; error: string }
  | { t: "next"; id: number; args?: Record<string, unknown> }
  | { t: "log"; level: "info" | "warn" | "error"; msg: string };
