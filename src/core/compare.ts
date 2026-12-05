import { MAX_DEPTH, allowsType, describeTypes, isRequired, typeOf } from "./schema.js";
import type { DriftFinding, SchemaNode } from "./types.js";

export interface CompareOptions {
  /** Report keys the contract has never seen, as "info". Off by default: new fields rarely break a frontend. */
  reportNewFields?: boolean;
}

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** $.user.age for normal keys, $["first name"] for anything else. */
function childPath(parent: string, key: string): string {
  return IDENTIFIER.test(key) ? `${parent}.${key}` : `${parent}[${JSON.stringify(key)}]`;
}

/**
 * Compare one observed response body against a stable contract.
 * Returns an empty array when the sample fits.
 */
export function compare(
  contract: SchemaNode,
  sample: unknown,
  options: CompareOptions = {},
): DriftFinding[] {
  // A contract with no observations can't say anything; the caller should not
  // compare during learning, but guard anyway instead of flagging everything.
  if (contract.count === 0) return [];

  const findings: DriftFinding[] = [];
  // Array elements share one path ($.users[*].age), so the same problem in 100
  // elements would produce 100 identical findings. Keep each one once.
  const seen = new Set<string>();
  const report = (finding: DriftFinding): void => {
    const key = `${finding.kind}|${finding.path}|${finding.expected}|${finding.actual}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push(finding);
  };

  compareNode(contract, sample, "$", 0, options, report);
  return findings;
}

function compareNode(
  node: SchemaNode,
  value: unknown,
  path: string,
  depth: number,
  options: CompareOptions,
  report: (finding: DriftFinding) => void,
): void {
  const actualType = typeOf(value);

  if (actualType === "null") {
    if (!allowsType(node, "null")) {
      report({ kind: "became_nullable", severity: "breaking", path, expected: describeTypes(node), actual: "null" });
    }
    return;
  }

  if (!allowsType(node, actualType)) {
    // Stop here: if $.user went from object to string, its children are
    // meaningless to check and would only add noise.
    report({ kind: "type_changed", severity: "breaking", path, expected: describeTypes(node), actual: actualType });
    return;
  }

  // Same cap as infer(): nothing below this depth was learned.
  if (depth >= MAX_DEPTH) return;

  if (actualType === "object") {
    compareObject(node, value as Record<string, unknown>, path, depth, options, report);
  } else if (actualType === "array" && node.items) {
    // No `items` means learning only saw empty arrays here: no element shape
    // to compare against, so elements are not checked.
    for (const element of value as unknown[]) {
      compareNode(node.items, element, `${path}[*]`, depth + 1, options, report);
    }
  }
}

function compareObject(
  node: SchemaNode,
  value: Record<string, unknown>,
  path: string,
  depth: number,
  options: CompareOptions,
  report: (finding: DriftFinding) => void,
): void {
  const properties = node.properties ?? {};

  for (const [key, entry] of Object.entries(properties)) {
    const keyPath = childPath(path, key);
    // Object.hasOwn, not `in`: "constructor" in {} is true via the prototype.
    if (!Object.hasOwn(value, key)) {
      if (isRequired(node, entry)) {
        report({ kind: "field_missing", severity: "breaking", path: keyPath, expected: describeTypes(entry.node), actual: "missing" });
      }
      continue;
    }
    compareNode(entry.node, value[key], keyPath, depth + 1, options, report);
  }

  if (options.reportNewFields) {
    for (const key of Object.keys(value)) {
      if (!Object.hasOwn(properties, key)) {
        report({ kind: "new_field", severity: "info", path: childPath(path, key), expected: "absent", actual: typeOf(value[key]) });
      }
    }
  }
}
