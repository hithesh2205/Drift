import { createHash } from "node:crypto";
import type { DriftFinding } from "./types.js";

/**
 * A stable id for "this exact problem on this endpoint".
 * The same drift seen 500 times gets the same fingerprint, so it becomes one
 * event with a count of 500 instead of 500 alerts.
 *
 * sha1 here is just a compact, fixed-length id (not used for security).
 */
export function fingerprint(endpointKey: string, finding: DriftFinding): string {
  const parts = [endpointKey, finding.kind, finding.path, finding.expected, finding.actual];
  return createHash("sha1").update(parts.join("\n")).digest("hex");
}
