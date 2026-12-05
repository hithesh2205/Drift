/**
 * Shared types for Drift's core logic.
 *
 * Integers and floats are both "number": JSON itself does not distinguish
 * them, and a backend returning 28.0 vs 28 is not something a frontend breaks on.
 */
export type JsonType = "string" | "number" | "boolean" | "null" | "object" | "array";

/** How many times each JSON type was observed at one position. Missing key = never seen. */
export type TypeCounts = Partial<Record<JsonType, number>>;

export interface PropertyEntry {
  node: SchemaNode;
  /** In how many of the parent's object observations this key existed. */
  presentCount: number;
}

/**
 * What was observed at one position in the JSON.
 * Schema nodes are treated as immutable: infer/merge never mutate inputs and
 * may share unchanged subtrees between results.
 */
export interface SchemaNode {
  types: TypeCounts;
  /** Total observations of this node (sum of all type counts). */
  count: number;
  /** Present once "object" has been seen here. Null-prototype dictionary. */
  properties?: Record<string, PropertyEntry>;
  /** Present once a non-empty array has been seen here: merged shape of all elements. */
  items?: SchemaNode;
}

export type ContractState = "learning" | "stable";
export type ContractSource = "inferred";

export interface Contract {
  /** e.g. "GET /users/:id 200" */
  endpointKey: string;
  state: ContractState;
  sampleCount: number;
  schema: SchemaNode;
  source: ContractSource;
  updatedAt: Date;
}

export type DriftKind = "type_changed" | "field_missing" | "became_nullable" | "new_field";
export type Severity = "breaking" | "info";

export interface DriftFinding {
  kind: DriftKind;
  severity: Severity;
  /** JSONPath-like location, e.g. "$.users[*].age" */
  path: string;
  expected: string;
  actual: string;
}

/** A persisted, deduplicated finding (Phase 3). */
export interface DriftEvent extends DriftFinding {
  fingerprint: string;
  endpointKey: string;
  firstSeenAt: Date;
  lastSeenAt: Date;
  occurrenceCount: number;
  resolved: boolean;
  usedByClient: boolean;
}
