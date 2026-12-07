export interface NavItem {
  href: string;
  label: string;
  /** Extra words the command palette matches on. */
  keywords?: string;
  match: (path: string) => boolean;
}

export interface NavGroup {
  label: string | null;
  items: NavItem[];
}

const exact = (href: string) => (p: string) => p === href;
const prefix = (href: string) => (p: string) => p === href || p.startsWith(`${href}/`);

export const NAV: NavGroup[] = [
  { label: null, items: [{ href: "/", label: "Overview", keywords: "home dashboard", match: exact("/") }] },
  {
    label: "Registry",
    items: [
      { href: "/servers", label: "Servers", keywords: "mcp registry sources", match: prefix("/servers") },
      { href: "/imports", label: "Add source", keywords: "import openapi postgres graphql mcp register", match: exact("/imports") },
      { href: "/imports/pending", label: "Pending approval", keywords: "approve reject imports", match: exact("/imports/pending") },
    ],
  },
  {
    label: "Tools",
    items: [
      { href: "/tools", label: "Tool explorer", keywords: "catalog schema", match: prefix("/tools") },
      { href: "/playground", label: "Playground", keywords: "invoke run call", match: exact("/playground") },
      { href: "/playground/history", label: "Run history", keywords: "runs playground", match: exact("/playground/history") },
    ],
  },
  {
    label: "Inspector",
    items: [{ href: "/traces", label: "Traces", keywords: "requests replay debug hops", match: prefix("/traces") }],
  },
  {
    label: "Access",
    items: [
      { href: "/access", label: "Principals & roles", keywords: "rbac api keys users service accounts", match: prefix("/access") },
      { href: "/space/apps", label: "Space apps", keywords: "oauth clients secrets mavio space", match: prefix("/space/apps") },
      { href: "/space", label: "My grants", keywords: "consent apps allowed", match: exact("/space") },
    ],
  },
  {
    label: "Observability",
    items: [
      { href: "/audit", label: "Audit log", keywords: "events who did what", match: prefix("/audit") },
      { href: "/metrics", label: "Metrics", keywords: "prometheus counters latency", match: prefix("/metrics") },
    ],
  },
  {
    label: "System",
    items: [{ href: "/system", label: "Health & plugins", keywords: "readiness vault plugins settings", match: prefix("/system") }],
  },
];

export const NAV_ITEMS: NavItem[] = NAV.flatMap((g) => g.items);

/** Breadcrumb trail for a path. Dynamic segments show as-is (server ids, trace ids). */
export function crumbs(path: string): Array<{ href: string; label: string }> {
  if (path === "/") return [{ href: "/", label: "Overview" }];
  const parts = path.split("/").filter(Boolean);
  const out: Array<{ href: string; label: string }> = [];
  let acc = "";
  for (const [i, part] of parts.entries()) {
    acc += `/${part}`;
    const nav = NAV_ITEMS.find((n) => n.href === acc);
    const prev = parts[i - 1];
    let label = nav?.label ?? decodeURIComponent(part);
    if (part === "traces" && prev) label = "Traces";
    if (part === "history" && prev && prev !== "playground") label = "Capability history";
    if (acc === "/space/apps") label = "Space apps";
    if (acc === "/space") label = "My grants";
    out.push({ href: acc, label });
  }
  return out;
}
