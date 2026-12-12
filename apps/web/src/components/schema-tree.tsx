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
}

function typeLabel(node: SchemaNode): string {
  if (node.$ref) return `ref ${node.$ref}`;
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
}: {
  schema: SchemaNode | Record<string, unknown>;
  depth?: number;
}): React.JSX.Element {
  const node = schema as SchemaNode;
  const required = new Set(node.required ?? []);
  const entries = Object.entries(node.properties ?? {});

  if (entries.length === 0 && !node.items) {
    return <p className="text-xs text-muted">{node.type ? `Takes ${typeLabel(node)}.` : "Takes no arguments."}</p>;
  }

  return (
    <ul className={`font-mono text-xs ${depth > 0 ? "ml-3 border-l border-rule pl-3" : ""}`}>
      {entries.map(([name, sub]) => {
        const nested = sub.properties || sub.items;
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
            {nested && <SchemaTree schema={sub.items ?? sub} depth={depth + 1} />}
          </li>
        );
      })}
      {node.items && entries.length === 0 && (
        <li className="py-1">
          <span className="text-muted">items: </span>
          <span className="text-accent">{typeLabel(node.items)}</span>
          <SchemaTree schema={node.items} depth={depth + 1} />
        </li>
      )}
    </ul>
  );
}
