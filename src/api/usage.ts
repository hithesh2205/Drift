import express from "express";
import { endpointKey, normalizePath, type CompiledPathRule } from "../core/normalizePath.js";

/** One report from client-sdk/trackUsage.ts: "on this endpoint, the UI read these paths". */
export interface UsageReport {
  endpoint: string;
  paths: string[];
}

// Reports come from browsers, so we don't trust their size.
const MAX_REPORTS = 100;
const MAX_PATHS_PER_REPORT = 1000;
const MAX_PATH_LENGTH = 500;

const ENDPOINT_KEY = /^[A-Z]+ \/\S* \d{3}$/;

/**
 * The SDK may send a full endpoint key ("GET /users/:id 200") or just the URL
 * it fetched ("/users/42", "https://api.example.com/users/42"). A URL is
 * normalized the same way the proxy does it and assumed to be GET + 200,
 * which is what a frontend reading data almost always means.
 */
export function resolveEndpoint(endpoint: string, rules: readonly CompiledPathRule[]): string {
  if (ENDPOINT_KEY.test(endpoint)) return endpoint;
  const path = URL.canParse(endpoint) ? new URL(endpoint).pathname : endpoint;
  return endpointKey("GET", normalizePath(path, rules), 200);
}

/** Returns the reports, or an error message for a 400. */
export function parseUsageBody(body: unknown): UsageReport[] | string {
  const reports = (body as { reports?: unknown } | null)?.reports;
  if (!Array.isArray(reports)) return 'expected { "reports": [{ "endpoint": string, "paths": string[] }] }';
  if (reports.length > MAX_REPORTS) return `at most ${MAX_REPORTS} reports per request`;

  for (const report of reports as Partial<UsageReport>[]) {
    if (typeof report?.endpoint !== "string" || !Array.isArray(report.paths)) return "each report needs an endpoint and a list of paths";
    if (report.paths.length > MAX_PATHS_PER_REPORT) return `at most ${MAX_PATHS_PER_REPORT} paths per report`;
    for (const path of report.paths) {
      if (typeof path !== "string" || !path.startsWith("$") || path.length > MAX_PATH_LENGTH) return `invalid path: ${String(path).slice(0, 50)}`;
    }
  }
  return reports as UsageReport[];
}

export interface UsageRouterDeps {
  rules: readonly CompiledPathRule[];
  onUsage: (endpointKey: string, paths: string[]) => Promise<void>;
}

/** POST /__drift/api/usage */
export function createUsageRouter({ rules, onUsage }: UsageRouterDeps): express.Router {
  const router = express.Router();

  // The frontend may be served from a different origin than Drift (e.g. a Vite
  // dev server on :5173), so this route allows cross-origin calls. It only
  // accepts field paths, never data, so allowing any origin is fine.
  router.use((req, res, next) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  });

  router.post("/", express.json({ limit: "256kb" }), async (req, res) => {
    const reports = parseUsageBody(req.body);
    if (typeof reports === "string") {
      res.status(400).json({ error: reports });
      return;
    }
    for (const report of reports) {
      await onUsage(resolveEndpoint(report.endpoint, rules), report.paths);
    }
    res.status(204).end();
  });

  return router;
}
