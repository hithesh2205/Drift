import { allowedTypes, isNullable, isRequired } from "./schema.js";
import type { SchemaNode } from "./types.js";

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/**
 * Render a learned schema as TypeScript-like text, for humans:
 *
 *   {
 *     id: number
 *     nickname?: string | null
 *     tags: string[]
 *   }
 *
 * "?" means optional (missing in some samples), "| null" means nullable.
 */
export function describeSchema(node: SchemaNode, indent = ""): string {
  const parts: string[] = [];
  for (const type of allowedTypes(node)) {
    if (type === "object") parts.push(describeObject(node, indent));
    else if (type === "array") parts.push(describeArray(node, indent));
    else if (type !== "null") parts.push(type);
  }
  if (isNullable(node)) parts.push("null");
  return parts.length > 0 ? parts.join(" | ") : "unknown";
}

function describeObject(node: SchemaNode, indent: string): string {
  const entries = Object.entries(node.properties ?? {});
  if (entries.length === 0) return "{}";

  const inner = indent + "  ";
  const lines = entries.map(([key, entry]) => {
    const name = IDENTIFIER.test(key) ? key : JSON.stringify(key);
    const optional = isRequired(node, entry) ? "" : "?";
    return `${inner}${name}${optional}: ${describeSchema(entry.node, inner)}`;
  });
  return `{\n${lines.join("\n")}\n${indent}}`;
}

function describeArray(node: SchemaNode, indent: string): string {
  // Only empty arrays were seen: we know nothing about the elements.
  if (!node.items) return "unknown[]";
  const element = describeSchema(node.items, indent);
  // Wrap unions so "(string | number)[]" doesn't read as "string | number[]".
  return allowedTypes(node.items).length > 1 ? `(${element})[]` : `${element}[]`;
}
