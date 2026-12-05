import type { ContractStore, ObserveResult } from "../contracts/store.js";
import { fingerprint } from "../core/fingerprint.js";
import { endpointKey, normalizePath, type CompiledPathRule } from "../core/normalizePath.js";
import type { Logger } from "../logger.js";
import { decodeBody } from "./decode.js";

/** Everything the analyzer needs about one response. Built by the proxy after the response is sent. */
export interface AnalysisJob {
  method: string;
  /** Original request URL (path + query); normalized here, off the hot path. */
  url: string;
  statusCode: number;
  contentEncoding: string | undefined;
  /** Copy of the raw (possibly compressed) body bytes. */
  body: Buffer;
}

export interface AnalyzerDeps {
  store: ContractStore;
  rules: readonly CompiledPathRule[];
  maxBodyBytes: number;
  logger: Logger;
  /** Called after each analyzed response; persistence and live alerts hook in here. */
  onResult?: (endpointKey: string, result: ObserveResult) => void | Promise<void>;
}

/** Builds the function the analysis queue runs for each copied response. */
export function createAnalyzer(deps: AnalyzerDeps): (job: AnalysisJob) => Promise<void> {
  const { store, rules, maxBodyBytes, logger, onResult } = deps;
  // Log each distinct problem once, not once per response: a broken endpoint
  // under load would otherwise flood the console. Counts live in the dashboard.
  const alreadyLogged = new Set<string>();

  return async (job) => {
    const decoded = await decodeBody(job.body, job.contentEncoding, maxBodyBytes);
    if (decoded === null || decoded.length === 0) return; // too large after decoding, or no body

    const key = endpointKey(job.method, normalizePath(job.url, rules), job.statusCode);

    let sample: unknown;
    try {
      sample = JSON.parse(decoded.toString("utf8"));
    } catch {
      // Labelled JSON but isn't: not our business to fail anything, just skip it.
      logger.warn(`${key}: body is not valid JSON, skipped`);
      return;
    }

    const result = store.observe(key, sample);
    if (result.status === "stabilized") {
      logger.info(`${key}: contract is now stable after ${result.contract.sampleCount} samples`);
    } else if (result.status === "compared" && result.findings.length > 0) {
      for (const f of result.findings) {
        const id = fingerprint(key, f);
        if (alreadyLogged.has(id)) continue;
        alreadyLogged.add(id);
        logger.warn(`${key}: ${f.kind} at ${f.path} (expected ${f.expected}, got ${f.actual})`);
      }
    }
    await onResult?.(key, result);
  };
}
