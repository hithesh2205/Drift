import { compare } from "../core/compare.js";
import { endpointKey, normalizePath, type CompiledPathRule } from "../core/normalizePath.js";
import type { DriftFinding, SchemaNode } from "../core/types.js";

/**
 * CI mode: check recorded responses against saved contracts.
 * Pure functions only; reading files and exit codes live in main.ts.
 */

/** One recorded response. In a samples file: { "endpoint": "GET /users/42", "status": 200, "body": {...} } */
export interface Sample {
  endpoint: string;
  status: number;
  body: unknown;
  /** Where it came from, for the report (file name, plus #index for files with several samples). */
  source: string;
}

export interface SampleResult {
  source: string;
  endpointKey: string;
  outcome: "ok" | "drift" | "no-contract";
  findings: DriftFinding[];
}

export interface CheckReport {
  results: SampleResult[];
  contractCount: number;
  breakingCount: number;
  /** False if any sample has a breaking finding. */
  passed: boolean;
}

export interface CheckOptions {
  reportNewFields?: boolean;
  rules?: readonly CompiledPathRule[];
}

const FULL_KEY = /^[A-Z]+ \S+ \d{3}$/;

/** "GET /users/42" + 200 -> "GET /users/:id 200". A full key is used as-is. */
export function sampleEndpointKey(endpoint: string, status: number, rules: readonly CompiledPathRule[] = []): string {
  if (FULL_KEY.test(endpoint)) return endpoint;
  const [method = "GET", path = "/"] = endpoint.trim().split(/\s+/, 2);
  return endpointKey(method, normalizePath(path, rules), status);
}

/** A samples file holds one sample object or a list of them. Throws if it doesn't. */
export function parseSamplesFile(json: unknown, fileName: string): Sample[] {
  const list = Array.isArray(json) ? json : [json];
  return list.map((item: unknown, index) => {
    const source = Array.isArray(json) ? `${fileName}#${index}` : fileName;
    const sample = item as Partial<Sample> | null;
    if (typeof sample?.endpoint !== "string" || !("body" in sample)) {
      throw new Error(`${source}: expected { "endpoint": "GET /path", "status": 200, "body": ... }`);
    }
    return { endpoint: sample.endpoint, status: typeof sample.status === "number" ? sample.status : 200, body: sample.body, source };
  });
}

export function runCheck(contracts: Map<string, SchemaNode>, samples: Sample[], options: CheckOptions = {}): CheckReport {
  const results = samples.map((sample): SampleResult => {
    const key = sampleEndpointKey(sample.endpoint, sample.status, options.rules);
    const contract = contracts.get(key);
    // An endpoint with no contract is skipped, not failed: it may simply be new.
    if (!contract) return { source: sample.source, endpointKey: key, outcome: "no-contract", findings: [] };

    const findings = compare(contract, sample.body, { reportNewFields: options.reportNewFields });
    const breaking = findings.some((f) => f.severity === "breaking");
    return { source: sample.source, endpointKey: key, outcome: breaking ? "drift" : "ok", findings };
  });

  const breakingCount = results.flatMap((r) => r.findings).filter((f) => f.severity === "breaking").length;
  return { results, contractCount: contracts.size, breakingCount, passed: breakingCount === 0 };
}

/** Plain-text report for a terminal or CI log. */
export function formatReport(report: CheckReport): string {
  const lines = [`drift check: ${report.results.length} sample(s) against ${report.contractCount} contract(s)`, ""];
  const keyWidth = Math.max(0, ...report.results.map((r) => r.endpointKey.length));

  for (const result of report.results) {
    const label = { ok: "ok  ", drift: "FAIL", "no-contract": "skip" }[result.outcome];
    const note = result.outcome === "no-contract" ? "  (no contract for this endpoint)" : "";
    lines.push(`  ${label}  ${result.endpointKey.padEnd(keyWidth)}  ${result.source}${note}`);
    for (const f of result.findings) {
      lines.push(`          ${f.severity.padEnd(8)} ${f.kind.padEnd(15)} ${f.path}  (expected ${f.expected}, got ${f.actual})`);
    }
  }

  const failedSamples = report.results.filter((r) => r.outcome === "drift").length;
  const skipped = report.results.filter((r) => r.outcome === "no-contract").length;
  const skippedNote = skipped > 0 ? `, ${skipped} skipped` : "";
  lines.push("");
  lines.push(
    report.passed
      ? `PASSED: no breaking drift${skippedNote}`
      : `FAILED: ${report.breakingCount} breaking finding(s) in ${failedSamples} sample(s)${skippedNote}`,
  );
  return lines.join("\n");
}
