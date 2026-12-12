"use client";

import type React from "react";
import { useMemo, useState, type FormEvent } from "react";
import {
  assignRole,
  createPrincipal,
  issueApiKey,
  listAssignments,
  listPrincipals,
  listRoles,
  unassignRole,
  type Principal,
  type Role,
  type RoleAssignment,
} from "@/lib/api";
import { describeError, useAsync } from "@/lib/use-async";
import {
  Badge,
  Button,
  ConfirmDialog,
  Dialog,
  Empty,
  ErrorNote,
  Field,
  Loading,
  Notice,
  PageHeader,
  SearchInput,
  Table,
  Tabs,
  Td,
  Th,
} from "@/components/ui";
import { SecretReveal } from "../space/apps/secret-reveal";

type Tab = "principals" | "assignments" | "roles";

function scopeText(s: RoleAssignment["scope"]): string {
  const parts = [
    s.workspace && `workspace ${s.workspace}`,
    s.project && `project ${s.project}`,
    s.server && `server ${s.server}`,
    s.tool && `tool ${s.tool}`,
  ].filter(Boolean);
  return parts.length ? parts.join(" / ") : "everywhere";
}

export default function AccessPage(): React.JSX.Element {
  const principals = useAsync(() => listPrincipals(), []);
  const assignments = useAsync(() => listAssignments(), []);
  const roles = useAsync(() => listRoles(), []);
  const [tab, setTab] = useState<Tab>("principals");
  const [q, setQ] = useState("");
  const [creating, setCreating] = useState(false);
  const [assignFor, setAssignFor] = useState<string | null>(null);
  const [keyFor, setKeyFor] = useState<Principal | null>(null);
  const [issued, setIssued] = useState<{ principal: Principal; apiKey: string } | null>(null);
  const [unassign, setUnassign] = useState<RoleAssignment | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const byPrincipal = useMemo(() => {
    const m = new Map<string, RoleAssignment[]>();
    for (const a of assignments.data ?? []) m.set(a.principalId, [...(m.get(a.principalId) ?? []), a]);
    return m;
  }, [assignments.data]);

  const needle = q.trim().toLowerCase();
  const plist = (principals.data ?? []).filter((p) => !needle || `${p.id} ${p.displayName}`.toLowerCase().includes(needle));
  const alist = (assignments.data ?? []).filter((a) => !needle || `${a.principalId} ${a.roleName}`.toLowerCase().includes(needle));

  async function run(fn: () => Promise<unknown>, msg?: string): Promise<boolean> {
    setBusy(true);
    setActionError(null);
    setNotice(null);
    try {
      await fn();
      if (msg) setNotice(msg);
      return true;
    } catch (e) {
      setActionError(describeError(e));
      return false;
    } finally {
      setBusy(false);
    }
  }

  // Every endpoint here needs workspace-admin; one 403 explains the whole page.
  const denied = [principals.error, assignments.error, roles.error].find((e) => e?.startsWith("Your role"));

  return (
    <div>
      <PageHeader
        title="Principals & roles"
        description="Who can call Mavio, with which role, and where. API keys belong to a principal and are shown once."
        actions={
          <>
            <Button onClick={() => setAssignFor("")} disabled={!!denied}>
              Assign role
            </Button>
            <Button variant="primary" onClick={() => setCreating(true)} disabled={!!denied}>
              New principal
            </Button>
          </>
        }
      />

      {denied ? (
        <ErrorNote>{denied} Managing principals needs the workspace admin permission.</ErrorNote>
      ) : (
        <>
          <div className="mb-4 space-y-3 empty:hidden">
            {issued && (
              <div className="rounded-lg border border-rule bg-panel p-4">
                <p className="mb-2 text-sm">
                  API key for <span className="font-mono">{issued.principal.id}</span>. Send it as{" "}
                  <code className="font-mono text-xs">Authorization: Bearer &lt;key&gt;</code>.
                </p>
                <SecretReveal secret={issued.apiKey} label="API key" />
                <button type="button" className="mt-2 text-xs text-muted hover:text-ink" onClick={() => setIssued(null)}>
                  I have stored it, dismiss
                </button>
              </div>
            )}
            {notice && <Notice>{notice}</Notice>}
            {actionError && <ErrorNote>{actionError}</ErrorNote>}
          </div>

          <Tabs
            label="Access sections"
            value={tab}
            onChange={setTab}
            tabs={[
              { value: "principals", label: "Principals", count: principals.data?.length },
              { value: "assignments", label: "Role assignments", count: assignments.data?.length },
              { value: "roles", label: "Roles", count: roles.data?.length },
            ]}
          />

          <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="pt-4">
            {tab !== "roles" && (
              <SearchInput label="Search" value={q} onChange={setQ} placeholder="Search principal or role" className="mb-3 w-full sm:w-72" />
            )}

            {tab === "principals" &&
              (principals.loading ? (
                <Loading />
              ) : principals.error ? (
                <ErrorNote onRetry={() => void principals.reload()}>{principals.error}</ErrorNote>
              ) : plist.length === 0 ? (
                <Empty title={needle ? "No principals match" : "No principals yet"} />
              ) : (
                <Table>
                  <thead>
                    <tr>
                      <Th>Principal</Th>
                      <Th>Type</Th>
                      <Th className="hidden md:table-cell">Workspace</Th>
                      <Th>Roles</Th>
                      <Th>
                        <span className="sr-only">Actions</span>
                      </Th>
                    </tr>
                  </thead>
                  <tbody>
                    {plist.map((p) => (
                      <tr key={p.id} className="hover:bg-panel-hover">
                        <Td>
                          <span className="font-mono text-[0.8125rem] text-ink">{p.id}</span>
                          {p.displayName && p.displayName !== p.id && <span className="block text-xs text-muted">{p.displayName}</span>}
                        </Td>
                        <Td>
                          <Badge>{p.type === "service" ? "Service" : "User"}</Badge>
                        </Td>
                        <Td className="hidden font-mono text-xs text-muted md:table-cell">{p.workspaceId}</Td>
                        <Td>
                          <span className="flex flex-wrap gap-1">
                            {(byPrincipal.get(p.id) ?? []).map((a) => (
                              <Badge key={a.id} tone="accent">
                                {a.roleName}
                              </Badge>
                            ))}
                            {!byPrincipal.get(p.id)?.length && <span className="text-xs text-subtle">none</span>}
                          </span>
                        </Td>
                        <Td className="whitespace-nowrap text-right">
                          <span className="inline-flex gap-2">
                            <Button size="sm" variant="ghost" onClick={() => setAssignFor(p.id)}>
                              Assign role
                            </Button>
                            <Button size="sm" onClick={() => setKeyFor(p)}>
                              Issue API key
                            </Button>
                          </span>
                        </Td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              ))}

            {tab === "assignments" &&
              (assignments.loading ? (
                <Loading />
              ) : assignments.error ? (
                <ErrorNote onRetry={() => void assignments.reload()}>{assignments.error}</ErrorNote>
              ) : alist.length === 0 ? (
                <Empty title={needle ? "No assignments match" : "No role assignments"} />
              ) : (
                <Table>
                  <thead>
                    <tr>
                      <Th>Principal</Th>
                      <Th>Role</Th>
                      <Th>Applies to</Th>
                      <Th>
                        <span className="sr-only">Actions</span>
                      </Th>
                    </tr>
                  </thead>
                  <tbody>
                    {alist.map((a) => (
                      <tr key={a.id} className="hover:bg-panel-hover">
                        <Td className="font-mono text-[0.8125rem]">{a.principalId}</Td>
                        <Td>
                          <Badge tone="accent">{a.roleName}</Badge>
                        </Td>
                        <Td className="text-xs text-muted">{scopeText(a.scope)}</Td>
                        <Td className="text-right">
                          <Button size="sm" variant="danger" onClick={() => setUnassign(a)}>
                            Remove
                          </Button>
                        </Td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              ))}

            {tab === "roles" &&
              (roles.loading ? (
                <Loading />
              ) : roles.error ? (
                <ErrorNote onRetry={() => void roles.reload()}>{roles.error}</ErrorNote>
              ) : (
                <RoleList roles={roles.data ?? []} />
              ))}
          </div>
        </>
      )}

      <CreatePrincipalDialog
        open={creating}
        onClose={() => setCreating(false)}
        onSubmit={async (p) => {
          const ok = await run(() => createPrincipal(p), `Created ${p.id}. Assign it a role so it can do something.`);
          if (ok) {
            setCreating(false);
            void principals.reload();
          }
          return ok;
        }}
        busy={busy}
      />

      <AssignDialog
        open={assignFor !== null}
        principalId={assignFor ?? ""}
        principals={principals.data ?? []}
        roles={roles.data ?? []}
        busy={busy}
        onClose={() => setAssignFor(null)}
        onSubmit={async (body) => {
          const ok = await run(() => assignRole(body), `Assigned ${body.roleName} to ${body.principalId}.`);
          if (ok) {
            setAssignFor(null);
            void assignments.reload();
          }
        }}
      />

      <ConfirmDialog
        open={keyFor !== null}
        onClose={() => setKeyFor(null)}
        title={`Issue an API key for ${keyFor?.id ?? ""}?`}
        body="The key acts with this principal's roles. It is shown once; store it somewhere safe."
        confirmLabel="Issue key"
        busy={busy}
        onConfirm={() => {
          const p = keyFor!;
          void run(async () => setIssued(await issueApiKey(p.id))).then(() => setKeyFor(null));
        }}
      />

      <ConfirmDialog
        open={unassign !== null}
        onClose={() => setUnassign(null)}
        title="Remove this role assignment?"
        danger
        busy={busy}
        confirmLabel="Remove"
        body={
          unassign && (
            <>
              <span className="font-mono text-ink">{unassign.principalId}</span> loses the{" "}
              <span className="text-ink">{unassign.roleName}</span> role ({scopeText(unassign.scope)}) immediately.
            </>
          )
        }
        onConfirm={() => {
          const a = unassign!;
          void run(() => unassignRole(a.id), `Removed ${a.roleName} from ${a.principalId}.`).then(() => {
            setUnassign(null);
            void assignments.reload();
          });
        }}
      />
    </div>
  );
}

function RoleList({ roles }: { roles: Role[] }): React.JSX.Element {
  const [open, setOpen] = useState<string | null>(null);
  if (roles.length === 0) return <Empty title="No roles" />;
  return (
    <ul className="divide-y divide-rule overflow-hidden rounded-lg border border-rule bg-panel">
      {roles.map((r) => {
        const isOpen = open === r.name;
        return (
          <li key={r.name}>
            <button
              type="button"
              aria-expanded={isOpen}
              onClick={() => setOpen(isOpen ? null : r.name)}
              className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left hover:bg-panel-hover"
            >
              <span className="flex items-center gap-2">
                <span className="font-mono text-[0.8125rem] text-ink">{r.name}</span>
                {r.inherits && r.inherits.length > 0 && <span className="text-xs text-muted">inherits {r.inherits.join(", ")}</span>}
              </span>
              <span className="tabular text-xs text-subtle">{r.permissions.length} rules</span>
            </button>
            {isOpen && (
              <ul className="space-y-1 border-t border-rule bg-ground px-4 py-3 font-mono text-xs">
                {r.permissions.map((p, i) => (
                  <li key={i} className="flex flex-wrap gap-2">
                    <span className={p.effect === "deny" ? "text-danger" : "text-success"}>{p.effect}</span>
                    <span className="text-ink">{p.action}</span>
                    <span className="text-muted">on {scopeText(p.scope ?? {})}</span>
                  </li>
                ))}
              </ul>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function CreatePrincipalDialog({
  open,
  onClose,
  onSubmit,
  busy,
}: {
  open: boolean;
  onClose: () => void;
  onSubmit: (p: Principal) => Promise<boolean>;
  busy: boolean;
}): React.JSX.Element {
  const [p, setP] = useState<Principal>({ id: "", type: "service", displayName: "", workspaceId: "default" });
  return (
    <Dialog open={open} onClose={onClose} title="New principal">
      <form
        className="space-y-4"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          void onSubmit({ ...p, id: p.id.trim(), displayName: p.displayName.trim() || p.id.trim() }).then((ok) => {
            if (ok) setP({ id: "", type: "service", displayName: "", workspaceId: p.workspaceId });
          });
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Id">
            <input required autoFocus value={p.id} onChange={(e) => setP({ ...p, id: e.target.value })} placeholder="ci-bot" className="field-mono" />
          </Field>
          <Field label="Type">
            <select value={p.type} onChange={(e) => setP({ ...p, type: e.target.value as Principal["type"] })} className="field">
              <option value="service">Service (machine)</option>
              <option value="user">User (person)</option>
            </select>
          </Field>
        </div>
        <Field label="Display name">
          <input value={p.displayName} onChange={(e) => setP({ ...p, displayName: e.target.value })} placeholder="CI pipeline" className="field" />
        </Field>
        <Field label="Workspace">
          <input required value={p.workspaceId} onChange={(e) => setP({ ...p, workspaceId: e.target.value })} className="field-mono" />
        </Field>
        <div className="flex justify-end gap-2 border-t border-rule pt-4">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" loading={busy}>
            Create principal
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function AssignDialog({
  open,
  principalId,
  principals,
  roles,
  busy,
  onClose,
  onSubmit,
}: {
  open: boolean;
  principalId: string;
  principals: Principal[];
  roles: Role[];
  busy: boolean;
  onClose: () => void;
  onSubmit: (body: { principalId: string; roleName: string; workspace?: string; project?: string; server?: string; tool?: string }) => Promise<void>;
}): React.JSX.Element {
  const [form, setForm] = useState({ principalId: "", roleName: "", workspace: "", project: "", server: "", tool: "" });
  const pid = form.principalId || principalId;
  return (
    <Dialog open={open} onClose={onClose} title="Assign role">
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          const opt = (v: string) => v.trim() || undefined;
          void onSubmit({
            principalId: pid,
            roleName: form.roleName,
            workspace: opt(form.workspace),
            project: opt(form.project),
            server: opt(form.server),
            tool: opt(form.tool),
          }).then(() => setForm({ principalId: "", roleName: "", workspace: "", project: "", server: "", tool: "" }));
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Principal">
            <select required value={pid} onChange={(e) => setForm({ ...form, principalId: e.target.value })} className="field-mono">
              <option value="">Choose</option>
              {principals.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.id}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Role">
            <select required value={form.roleName} onChange={(e) => setForm({ ...form, roleName: e.target.value })} className="field-mono">
              <option value="">Choose</option>
              {roles.map((r) => (
                <option key={r.name} value={r.name}>
                  {r.name}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <fieldset>
          <legend className="mb-1.5 text-xs font-medium text-muted">Limit to (optional; leave empty for everywhere)</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            {(["workspace", "project", "server", "tool"] as const).map((k) => (
              <input
                key={k}
                aria-label={k}
                value={form[k]}
                onChange={(e) => setForm({ ...form, [k]: e.target.value })}
                placeholder={k}
                className="field-mono"
              />
            ))}
          </div>
        </fieldset>
        <div className="flex justify-end gap-2 border-t border-rule pt-4">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" loading={busy}>
            Assign
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
