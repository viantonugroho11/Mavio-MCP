# ADR-008: Sandbox plugins in worker_threads → isolated-vm

**Status:** Amended 2026-12-23: one restricted process per plugin, see below
**Date:** 2026-08-03
**Deciders:** Platform Architecture, Security

## Context
Third-party plugins can add importers, transports, auth, UI extensions, and middleware. They must not exfiltrate secrets, escape into the host process, or grant themselves capabilities they weren't granted.

## Decision
Ship plugin sandboxing in two waves:
1. **Phase 3 (v0.4):** Node `worker_threads` + capability grants declared in plugin manifest + install-time consent + Sigstore signature verification.
2. **Phase 4+ (v1.0):** Migrate to `isolated-vm` for stronger isolation where the plugin API surface allows.

## Options Considered

### Option A: Full trust
**Pros:** Simplest.
**Cons:** Any malicious plugin compromises the process. Unacceptable.

### Option B: worker_threads + capability model
**Pros:** Native, well-supported; message-passing boundary; capabilities gate network/fs/secret access.
**Cons:** Same V8 isolate as host — memory isolation weaker than isolated-vm.

### Option C: isolated-vm from day one
**Pros:** Real V8 isolate boundary.
**Cons:** Ergonomic cost for plugin authors (no direct Node module access); slower iteration on plugin API surface.

### Option D: OS-level sandbox (containers, Firecracker)
**Pros:** Strongest isolation.
**Cons:** Massive ops overhead for OSS deployments; overkill for the threat model.

## Trade-off Analysis
Start with the pragmatic option that gets a plugin ecosystem shipping, plus signature verification and capability grants to raise the bar meaningfully. Migrate to isolated-vm once the plugin API is stable and we know which surfaces need harder isolation.

## Consequences
- Plugin API must be message-passable (no shared mutable state across the boundary).
- UI extensions run in the browser sandbox with CSP; server-side UI code (e.g., SSR) still worker-isolated.
- Revisit at v1.0: measure real-world exploits and pick isolated-vm scope.

## Amendment (2026-12-23): a restricted process per plugin
`worker_threads` is not a security boundary: a worker can read the environment, open files and start
programs like the main thread. `isolated-vm` is a boundary, but its maintainer has put it in maintenance mode
and plugins could not use npm packages in it. Each enabled plugin now runs in its own Node process instead:

- The process starts with Node's permission model: it can read its own folder and `node_modules`, and cannot
  write files, start programs or load native addons. Its environment holds only `NODE_ENV`; it has no database, vault or
  Redis access. Memory is limited to 256 MB, and calls have timeouts.
- `mavioApi`, `contributes` and `permissions` are read from the `mavio` field of `package.json`, so no plugin code runs before
  an administrator enables it. Approval covers the version and permissions seen at that moment; any change
  needs approval again.
- A plugin can offer importers and tool-call middleware. Transports, auth providers and UI extensions were declared in the
  SDK but never connected, and were removed.
- What an importer returns is checked again by the server. It cannot create stdio servers or refer to server secrets.
- Middleware fails closed: when the plugin is down, the call fails instead of skipping it.

**Limits.** Node describes its permission model as a guard for trusted code, not a sandbox against hostile
code. Node 24 also cannot block network access, so `network` is shown to the administrator but not enforced
there. Run plugins you would accept as a dependency; hostile plugins still need a container around them.

## Action Items
- [x] Manifest with `contributes` and `permissions`.
- [x] Consent when a plugin is enabled, and again when it changes.
- [ ] Sigstore verification. The marketplace checks SHA-256 and Ed25519 signatures.
- [ ] Enforce `network` once the server runs on a Node version with `--allow-net`.
