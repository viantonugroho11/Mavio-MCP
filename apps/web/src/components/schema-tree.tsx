import type React from "react";
interface SchemaNode {
  type?: string | string[];
  description?: string;
  properties?: Record<string, SchemaNode>;
  items?: SchemaNode;
  required?: string[];
  enum?: unknown[];
  format?: string;
  default?: unknown;
  $ref?: string;
  $defs?: Record<string, SchemaNode>;
}

const refName = (node: SchemaNode): string | undefined => node.$ref?.replace(/^#\/\$defs\//, "");

function typeLabel(node: SchemaNode): string {
  if (node.$ref) return refName(node)!;
  if (Array.isArray(node.type)) return node.type.join(" | ");
  if (node.type) return node.type;
  if (node.properties) return "object";
  if (node.items) return "array";
  if (node.enum) return "enum";
  return "any";
}

/** JSON Schema as an indented property list: name, type, required marker, enum, description. */
export function SchemaTree({
  schema,
  depth = 0,
  defs = (schema as SchemaNode).$defs ?? {},
  open = [],
}: {
  schema: SchemaNode | Record<string, unknown>;
  depth?: number;
  /** Shared schemas that `$ref` points to. */
  defs?: Record<string, SchemaNode>;
  /** References already expanded above this node, so a recursive schema stops. */
  open?: readonly string[];
}): React.JSX.Element {
  const raw = schema as SchemaNode;
  const ref = refName(raw);
  const node = (ref && defs[ref]) || raw;
  const path = ref ? [...open, ref] : open;
  const required = new Set(node.required ?? []);
  const entries = Object.entries(node.properties ?? {});

  if (entries.length === 0 && !node.items) {
    return <p className="text-xs text-muted">{node.type ? `Takes ${typeLabel(node)}.` : "Takes no arguments."}</p>;
  }

  return (
    <ul className={`font-mono text-xs ${depth > 0 ? "ml-3 border-l border-rule pl-3" : ""}`}>
      {entries.map(([name, sub]) => {
        const inner = sub.items ?? sub;
        const innerRef = refName(inner);
        const nested = innerRef ? innerRef in defs && !path.includes(innerRef) : sub.properties || sub.items;
        return (
          <li key={name} className="py-1">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <span className="text-ink">{name}</span>
              <span className="text-accent">{typeLabel(sub)}</span>
              {sub.format && <span className="text-subtle">{sub.format}</span>}
              {required.has(name) && <span className="font-sans text-2xs text-bronze">required</span>}
              {sub.enum && (
                <span className="text-muted">one of {sub.enum.map((v) => JSON.stringify(v)).join(", ")}</span>
              )}
              {sub.default !== undefined && <span className="text-subtle">default {JSON.stringify(sub.default)}</span>}
            </div>
            {sub.description && <p className="mt-0.5 font-sans text-xs text-muted">{sub.description}</p>}
            {nested && <SchemaTree schema={inner} depth={depth + 1} defs={defs} open={path} />}
          </li>
        );
      })}
      {node.items && entries.length === 0 && (
        <li className="py-1">
          <span className="text-muted">items: </span>
          <span className="text-accent">{typeLabel(node.items)}</span>
          {!path.includes(refName(node.items) ?? "") && (
            <SchemaTree schema={node.items} depth={depth + 1} defs={defs} open={path} />
          )}
        </li>
      )}
    </ul>
  );
}
