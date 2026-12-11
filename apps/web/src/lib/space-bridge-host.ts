import { apiUrl } from "./api";

/**
 * Portal side of the Space bridge (ADR-034). Listens to one sandboxed frame,
 * forwards its `call` messages to the server with the viewer's session, and
 * answers the frame. The frame never sees a credential, and `confirmed` is set
 * here only after the viewer confirms in the portal's own dialog.
 */

type PageMessage =
  | { type: "call"; id: string; integration: string; tool: string; args: Record<string, unknown> }
  | { type: "route"; id: string; path: string }
  | { type: "openLink"; id: string; url: string };

export interface BridgeHostOptions {
  frame: HTMLIFrameElement;
  appId: string;
  /** Asks the viewer to confirm one call. Resolves true only on an explicit yes. */
  confirm: (fqName: string) => Promise<boolean>;
  /** Routes inside the Space (the portal owns its own URL). */
  navigate: (path: string) => void;
  /** Opens an outbound https link after the portal decides it may. */
  openLink: (url: string) => void;
}

const SAFE_PATH = /^\/[^\s]*$/;

export function attachSpaceBridge(opts: BridgeHostOptions): () => void {
  const onMessage = (event: MessageEvent): void => {
    // Only the frame we mounted may talk to the host.
    if (event.source !== opts.frame.contentWindow) return;
    const msg = event.data as PageMessage | undefined;
    if (!msg || typeof msg !== "object" || typeof msg.id !== "string") return;
    void handle(msg, opts);
  };
  window.addEventListener("message", onMessage);
  return () => window.removeEventListener("message", onMessage);
}

async function handle(msg: PageMessage, opts: BridgeHostOptions): Promise<void> {
  if (msg.type === "route") {
    if (typeof msg.path === "string" && SAFE_PATH.test(msg.path) && !msg.path.startsWith("//")) {
      opts.navigate(msg.path);
      return reply(opts, msg.id, { ok: true, result: null });
    }
    return reply(opts, msg.id, { ok: false, error: { code: "BAD_ROUTE", message: "route refused" } });
  }
  if (msg.type === "openLink") {
    try {
      const u = new URL(String(msg.url));
      if (u.protocol !== "https:") throw new Error("not https");
      opts.openLink(u.toString());
      return reply(opts, msg.id, { ok: true, result: null });
    } catch {
      return reply(opts, msg.id, { ok: false, error: { code: "BAD_LINK", message: "link refused" } });
    }
  }
  if (msg.type === "call") {
    return handleCall(msg, opts);
  }
  return reply(opts, (msg as { id: string }).id, { ok: false, error: { code: "BAD_MESSAGE", message: "unknown message" } });
}

async function handleCall(
  msg: Extract<PageMessage, { type: "call" }>,
  opts: BridgeHostOptions,
): Promise<void> {
  const fq = `${msg.integration}.${msg.tool}`;
  const body = { id: msg.id, integration: msg.integration, tool: msg.tool, args: msg.args ?? {} };
  let res = await post(opts.appId, { ...body, confirmed: false });
  if (res.status === 428) {
    const yes = await opts.confirm(fq);
    if (!yes) return reply(opts, msg.id, { ok: false, error: { code: "DENIED", message: "not confirmed" } });
    res = await post(opts.appId, { ...body, confirmed: true });
  }
  const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  // Success and tool-level errors come back as { id, ok, ... }. HTTP-level
  // refusals (403, 400, 429) come back as Nest's { code?, message }.
  if (json && typeof json.ok === "boolean") {
    return reply(opts, msg.id, json);
  }
  const code = typeof json?.code === "string" ? json.code : `HTTP_${res.status}`;
  const message = typeof json?.message === "string" ? json.message : "call refused";
  return reply(opts, msg.id, { ok: false, error: { code, message } });
}

function post(appId: string, body: unknown): Promise<Response> {
  return fetch(`${apiUrl()}/api/space/apps/${encodeURIComponent(appId)}/call`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function reply(opts: BridgeHostOptions, id: string, payload: Record<string, unknown>): void {
  // The frame has an opaque origin, so its origin cannot be named as a target.
  opts.frame.contentWindow?.postMessage({ id, ...payload }, "*");
}
