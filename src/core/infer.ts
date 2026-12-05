import { MAX_DEPTH, emptyDict, typeOf } from "./schema.js";
import { merge } from "./merge.js";
import type { PropertyEntry, SchemaNode } from "./types.js";

/**
 * Build a schema node from a single JSON sample.
 *
 * - Objects: every key becomes a property with presentCount 1.
 * - Arrays: all elements are inferred and merged into one `items` node, so
 *   [1, "a"] gives items of type number | string.
 * - Empty arrays: no `items` at all. They tell us nothing about element shape,
 *   and leaving `items` out means merge() can't erase a shape learned elsewhere.
 */
export function infer(value: unknown, depth = 0): SchemaNode {
  const type = typeOf(value);
  const node: SchemaNode = { types: { [type]: 1 }, count: 1 };

  // At the depth cap we record the type but don't look inside.
  if (depth >= MAX_DEPTH) return node;

  if (type === "object") {
    const properties = emptyDict<PropertyEntry>();
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      properties[key] = { node: infer(child, depth + 1), presentCount: 1 };
    }
    node.properties = properties;
  } else if (type === "array") {
    let items: SchemaNode | undefined;
    for (const element of value as unknown[]) {
      const elementNode = infer(element, depth + 1);
      items = items ? merge(items, elementNode) : elementNode;
    }
    if (items) node.items = items;
  }

  return node;
}
