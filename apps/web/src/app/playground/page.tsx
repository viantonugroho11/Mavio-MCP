"use client";

import type React from "react";
import Link from "next/link";
import { Suspense, useEffect, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { getCapabilities, invokePlayground, listRuns, listServers, type PlaygroundRun } from "@/lib/api";
import { describeError, useAsync } from "@/lib/use-async";
import { exampleFromSchema, relativeTime } from "@/lib/format";
import { SchemaTree } from "@/components/schema-tree";
import { Badge, Button, CodeBlock, ErrorNote, Field, Loading, PageHeader, Panel, Spinner } from "@/components/ui";

export default function PlaygroundPage(): React.JSX.Element {
  return (
    <Suspense fallback={<Loading label="Loading playground" />}>
      <Playground />
    </Suspense>
  );
}

interface Outcome {
  runId: string;
  latencyMs: number;
  response: unknown;
  at: string;
}

/** MCP tools report failure inside a successful response with `isError: true`. */
function toolFailed(response: unknown): boolean {
  if (!response || typeof response !== "object") return false;
  const r = response as { isError?: boolean; error?: unknown };
  return r.isError === true || r.error !== undefined;
}

function Playground(): React.JSX.Element {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const serverId = params.get("server") ?? "";
  const toolName = params.get("tool") ?? "";

  const servers = useAsync(() => listServers(), []);
  const caps = useAsync(async () => (serverId ? (await getCapabilities(serverId)).tools ?? [] : []), [serverId]);
  const runs = useAsync(async () => (serverId ? listRuns(serverId) : ([] as PlaygroundRun[])), [serverId]);

  const [argsText, setArgsText] = useState("{}");
  const [pending, setPending] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [error, setError] = useState<string | null>(null);

  const tools = useMemo(() => caps.data ?? [], [caps.data]);
  const tool = useMemo(() => tools.find((t) => t.name === toolName), [tools, toolName]);

  const select = (next: { server?: string; tool?: string }): void => {
    const q = new URLSearchParams();
    const s = next.server ?? serverId;
    const t = next.server !== undefined && next.server !== serverId ? "" : (next.tool ?? toolName);
    if (s) q.set("server", s);
    if (t) q.set("tool", t);
    router.replace(`${pathname}?${q.toString()}`);
  };

  // Pick the first tool when a server is chosen without one.
  useEffect(() => {
    if (serverId && !toolName && tools.length) select({ tool: tools[0]!.name });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverId, toolName, tools]);

  // Fresh arguments skeleton whenever the tool changes.
  useEffect(() => {
    if (tool) setArgsText(JSON.stringify(exampleFromSchema(tool.inputSchema), null, 2));
    setOutcome(null);
    setError(null);
  }, [tool]);

  const parsed = useMemo((): { ok: true; value: Record<string, unknown> } | { ok: false; message: string } => {
    try {
      const v = JSON.parse(argsText) as unknown;
      if (!v || typeof v !== "object" || Array.isArray(v)) return { ok: false, message: "Arguments must be a JSON object." };
      return { ok: true, value: v as Record<string, unknown> };
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : "Invalid JSON" };
    }
  }, [argsText]);

  const canRun = Boolean(serverId && toolName && parsed.ok && !pending);

  const run = async (): Promise<void> => {
    if (!canRun || !parsed.ok) return;
    setError(null);
    setPending(true);
    try {
      const r = await invokePlayground(serverId, toolName, parsed.value);
      setOutcome({ ...r, at: new Date().toISOString() });
      void runs.reload();
    } catch (e) {
      setOutcome(null);
      setError(describeError(e));
    } finally {
      setPending(false);
    }
  };

  const failed = outcome ? toolFailed(outcome.response) : false;
  const recent = (runs.data ?? []).filter((r) => !toolName || r.toolName === toolName).slice(0, 8);

  return (
    <div>
      <PageHeader
        title="Playground"
        description="Call a tool through Mavio and read the raw response. Every run is recorded."
        actions={
          <Link href="/playground/history" className="text-sm text-muted hover:text-ink">
            Run history
          </Link>
        }
      />

      {servers.error && (
        <div className="mb-4">
          <ErrorNote onRetry={() => void servers.reload()}>{servers.error}</ErrorNote>
        </div>
      )}

      <div className="grid gap-5 xl:grid-cols-2">
        {/* Request */}
        <Panel className="flex min-w-0 flex-col">
          <div className="grid gap-3 border-b border-rule p-4 sm:grid-cols-2">
            <Field label="Server">
              <select value={serverId} onChange={(e) => select({ server: e.target.value })} className="field-mono">
                <option value="">{servers.loading ? "Loading…" : "Choose a server"}</option>
                {(servers.data ?? []).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.id}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Tool">
              <select
                value={toolName}
                onChange={(e) => select({ tool: e.target.value })}
                disabled={!tools.length}
                className="field-mono"
              >
                {!serverId && <option value="">Choose a server first</option>}
                {serverId && caps.loading && <option value="">Loading tools…</option>}
                {serverId && !caps.loading && !tools.length && <option value="">No tools on this server</option>}
                {tools.map((t) => (
                  <option key={t.name} value={t.name}>
                    {t.name}
                  </option>
                ))}
              </select>
            </Field>
            {caps.error && <p className="text-xs text-danger sm:col-span-2">{caps.error}</p>}
            {tool?.description && <p className="text-sm text-muted sm:col-span-2">{tool.description}</p>}
          </div>

          <div className="flex items-center justify-between gap-2 px-4 pt-3">
            <label htmlFor="args" className="text-xs font-medium text-muted">
              Arguments
            </label>
            <div className="flex gap-1">
              <Button
                size="sm"
                variant="ghost"
                disabled={!tool}
                onClick={() => tool && setArgsText(JSON.stringify(exampleFromSchema(tool.inputSchema), null, 2))}
              >
                Reset from schema
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={!parsed.ok}
                onClick={() => parsed.ok && setArgsText(JSON.stringify(parsed.value, null, 2))}
              >
                Format
              </Button>
            </div>
          </div>
          <div className="px-4 pb-3 pt-1.5">
            <textarea
              id="args"
              value={argsText}
              onChange={(e) => setArgsText(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  void run();
                }
              }}
              rows={12}
              spellCheck={false}
              aria-invalid={!parsed.ok}
              aria-describedby="args-status"
              className={`field-mono min-h-[12rem] resize-y leading-relaxed scrollbar-thin ${parsed.ok ? "" : "border-danger/60 focus:border-danger"}`}
            />
            <p id="args-status" className={`mt-1 text-xs ${parsed.ok ? "text-subtle" : "text-danger"}`}>
              {parsed.ok ? "Valid JSON object." : parsed.message}
            </p>
          </div>

          <div className="flex items-center justify-between gap-3 border-t border-rule px-4 py-3">
            <span className="text-xs text-subtle">
              <kbd className="kbd">⌘</kbd> <kbd className="kbd">Enter</kbd> to run
            </span>
            <Button variant="primary" onClick={() => void run()} disabled={!canRun} loading={pending}>
              {pending ? "Running" : "Run tool"}
            </Button>
          </div>

          {tool && (
            <details className="group border-t border-rule">
              <summary className="cursor-pointer list-none px-4 py-2.5 text-xs font-medium text-muted hover:text-ink">
                <span className="mr-1 inline-block transition-transform group-open:rotate-90">›</span> Input schema reference
              </summary>
              <div className="max-h-80 overflow-auto px-4 pb-4 scrollbar-thin">
                <SchemaTree schema={tool.inputSchema} />
              </div>
            </details>
          )}
        </Panel>

        {/* Response */}
        <div className="flex min-w-0 flex-col gap-5">
          <Panel className="min-h-[16rem]">
            <div className="flex items-center justify-between gap-2 border-b border-rule px-4 py-2.5">
              <h2 className="text-sm font-semibold">Response</h2>
              {outcome && (
                <span className="flex items-center gap-2 text-xs text-muted">
                  {failed ? <Badge tone="danger">Tool error</Badge> : <Badge tone="success">OK</Badge>}
                  <span className="tabular">{outcome.latencyMs} ms</span>
                  <span className="font-mono text-2xs text-subtle" title="Run id">
                    {outcome.runId}
                  </span>
                </span>
              )}
            </div>
            <div className="p-4">
              {pending ? (
                <div className="flex items-center gap-2 py-8 text-sm text-muted">
                  <Spinner /> Waiting for {serverId}.{toolName}
                </div>
              ) : error ? (
                <ErrorNote>
                  <p className="font-medium">The call did not reach the tool.</p>
                  <p className="mt-1">{error}</p>
                </ErrorNote>
              ) : outcome ? (
                <CodeBlock value={outcome.response} title={failed ? "Error payload" : "Result"} tone={failed ? "danger" : undefined} maxHeight="max-h-[28rem]" />
              ) : (
                <p className="py-8 text-center text-sm text-muted">
                  {serverId ? "Run the tool to see its response here." : "Choose a server and a tool to begin."}
                </p>
              )}
            </div>
          </Panel>

          <Panel>
            <div className="flex items-center justify-between border-b border-rule px-4 py-2.5">
              <h2 className="text-sm font-semibold">Recent runs{toolName ? ` of ${toolName}` : ""}</h2>
              <Link href="/playground/history" className="text-xs text-muted hover:text-ink">
                All runs
              </Link>
            </div>
            {!serverId ? (
              <p className="px-4 py-4 text-sm text-muted">Runs for the selected server appear here.</p>
            ) : runs.loading ? (
              <Loading />
            ) : runs.error ? (
              <p className="px-4 py-4 text-sm text-danger">{runs.error}</p>
            ) : recent.length === 0 ? (
              <p className="px-4 py-4 text-sm text-muted">No runs yet.</p>
            ) : (
              <ul className="divide-y divide-rule">
                {recent.map((r) => (
                  <li key={r.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setArgsText(JSON.stringify(r.arguments ?? {}, null, 2));
                        setOutcome({ runId: r.id, latencyMs: r.latencyMs, response: r.response, at: r.invokedAt });
                        setError(null);
                      }}
                      className="flex w-full items-center justify-between gap-3 px-4 py-2 text-left text-sm hover:bg-panel-hover"
                      title="Load these arguments and this response"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <span className={`lamp ${r.status === "ok" ? "lamp-on" : "lamp-off"}`} aria-hidden="true" />
                        <span className="sr-only">{r.status}</span>
                        <span className="truncate font-mono text-xs">{r.toolName}</span>
                      </span>
                      <span className="tabular shrink-0 text-xs text-muted">
                        {r.latencyMs} ms · {relativeTime(r.invokedAt)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      </div>
    </div>
  );
}
