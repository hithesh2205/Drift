import { emptyDict } from "./schema.js";
import type { JsonType, PropertyEntry, SchemaNode, TypeCounts } from "./types.js";

/** A node with no observations. merge(emptyNode(), x) is equivalent to x. */
export function emptyNode(): SchemaNode {
  return { types: {}, count: 0 };
}

function mergeTypeCounts(a: TypeCounts, b: TypeCounts): TypeCounts {
  const result: TypeCounts = { ...a };
  for (const [type, n] of Object.entries(b) as [JsonType, number][]) {
    result[type] = (result[type] ?? 0) + n;
  }
  return result;
}

/**
 * Merge two property maps.
 * A key present on only one side keeps its presentCount. Since the parent's
 * object count still grows by the other side's observations, that key
 * automatically becomes optional (presentCount < objectCount).
 */
function mergeProperties(
  a: Record<string, PropertyEntry> | undefined,
  b: Record<string, PropertyEntry> | undefined,
): Record<string, PropertyEntry> | undefined {
  if (!a) return b;
  if (!b) return a;

  const result = emptyDict<PropertyEntry>();
  for (const key of Object.keys(a)) result[key] = a[key]!;
  for (const key of Object.keys(b)) {
    const fromB = b[key]!;
    const fromA = result[key];
    result[key] = fromA
      ? { node: merge(fromA.node, fromB.node), presentCount: fromA.presentCount + fromB.presentCount }
      : fromB;
  }
  return result;
}

/**
 * Combine two schema nodes into one that describes both sets of observations.
 * Pure: inputs are never mutated (unchanged subtrees may be shared).
 * Commutative and associative, so the order samples arrive in doesn't matter.
 */
export function merge(a: SchemaNode, b: SchemaNode): SchemaNode {
  const result: SchemaNode = {
    types: mergeTypeCounts(a.types, b.types),
    count: a.count + b.count,
  };

  const properties = mergeProperties(a.properties, b.properties);
  if (properties) result.properties = properties;

  // Only one side has items when the other side saw no arrays or only empty ones;
  // in that case the learned shape is kept as-is.
  const items = a.items && b.items ? merge(a.items, b.items) : (a.items ?? b.items);
  if (items) result.items = items;

  return result;
}
