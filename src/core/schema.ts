import type { JsonType, PropertyEntry, SchemaNode } from "./types.js";

/**
 * Maximum nesting depth that inference and comparison descend into.
 * Beyond this, only the type at that position is recorded/checked. This keeps a
 * hostile body like [[[[...]]]] (hundreds of thousands deep) from overflowing the stack.
 * Both infer and compare use the same limit, so they always agree on what was learned.
 */
export const MAX_DEPTH = 64;

/** Fixed order so union strings like "number | string" are stable (needed for fingerprints). */
const TYPE_ORDER: readonly JsonType[] = ["string", "number", "boolean", "object", "array", "null"];

/** The JSON type of a value produced by JSON.parse. */
export function typeOf(value: unknown): JsonType {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  switch (typeof value) {
    case "string":
      return "string";
    case "number":
      return "number";
    case "boolean":
      return "boolean";
    case "object":
      return "object";
    default:
      // undefined, functions, bigint, symbol: never produced by JSON.parse.
      throw new TypeError(`Not a JSON value: ${typeof value}`);
  }
}

/**
 * A dictionary with no prototype. Real JSON can contain keys like "__proto__" or
 * "constructor"; on a normal {} those would hit Object.prototype instead of our data.
 */
export function emptyDict<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
}

/** Types observed at least once at this node, in stable order. */
export function allowedTypes(node: SchemaNode): JsonType[] {
  return TYPE_ORDER.filter((t) => (node.types[t] ?? 0) > 0);
}

export function allowsType(node: SchemaNode, type: JsonType): boolean {
  return (node.types[type] ?? 0) > 0;
}

export function isNullable(node: SchemaNode): boolean {
  return allowsType(node, "null");
}

/** More than one non-null type, e.g. string | number. */
export function isUnion(node: SchemaNode): boolean {
  return allowedTypes(node).filter((t) => t !== "null").length > 1;
}

/**
 * Required = the key was present every time the parent was seen as an object.
 * We compare against types.object (not count) because the parent itself may
 * sometimes have been null; those observations say nothing about its keys.
 */
export function isRequired(parent: SchemaNode, entry: PropertyEntry): boolean {
  return entry.presentCount === (parent.types.object ?? 0);
}

/** "number", "string | number", "number | null" */
export function describeTypes(node: SchemaNode): string {
  return allowedTypes(node).join(" | ");
}

/**
 * Rebuild a schema that went through JSON (MongoDB, an exported file).
 * JSON.parse gives back normal objects; this turns the property maps back into
 * null-prototype dictionaries, the same as infer() creates, so keys like
 * "constructor" behave the same after a restart or in CI.
 */
export function restoreSchema(node: SchemaNode): SchemaNode {
  const restored: SchemaNode = { types: { ...node.types }, count: node.count };
  if (node.properties) {
    const properties = emptyDict<PropertyEntry>();
    for (const [key, entry] of Object.entries(node.properties)) {
      properties[key] = { node: restoreSchema(entry.node), presentCount: entry.presentCount };
    }
    restored.properties = properties;
  }
  if (node.items) restored.items = restoreSchema(node.items);
  return restored;
}
