import { existsSync, readFileSync } from "node:fs";
import type { PathRule } from "./core/normalizePath.js";

export interface DriftConfig {
  /** Backend base URL, e.g. "http://localhost:5000" */
  target: string;
  /** Port Drift listens on. */
  port: number;
  /** Samples used to learn a contract before it is frozen. */
  learningSamples: number;
  /** Largest response copy (and decoded body) we analyze, in bytes. */
  maxBodyBytes: number;
  /** Analyze 1 in N eligible responses. 1 = analyze all. */
  sampleRate: number;
  /** Report keys the contract has never seen (as "info"). */
  reportNewFields: boolean;
  /**
   * Rewrite the Host header to the target's host. Needed for most real
   * backends (virtual hosts, public APIs); turn off for a fully transparent proxy.
   */
  changeOrigin: boolean;
  /** Pending analysis jobs above this are dropped instead of growing memory. */
  maxQueueLength: number;
  /** Extra path normalization rules (regex -> placeholder). */
  pathRules: PathRule[];
  /** MongoDB connection string. Leave out to run in memory only (nothing survives a restart). */
  mongoUri?: string;
  /** How often buffered contracts and stats are written to MongoDB, in ms. */
  flushIntervalMs: number;
  /** Folder with the built dashboard, relative to where Drift is started. */
  dashboardDir: string;
}

export const DEFAULT_CONFIG: Omit<DriftConfig, "target"> = {
  port: 4000,
  learningSamples: 20,
  maxBodyBytes: 1024 * 1024,
  sampleRate: 1,
  reportNewFields: false,
  changeOrigin: true,
  maxQueueLength: 1000,
  pathRules: [],
  flushIntervalMs: 3000,
  dashboardDir: "dashboard-ui/dist",
};

function isPositiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

/**
 * Fill defaults and validate. Collects every problem into one error so a bad
 * config file can be fixed in one go. Throws on any invalid field.
 */
export function resolveConfig(input: unknown): DriftConfig {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new Error("Invalid config: expected a JSON object");
  }
  const merged = { ...DEFAULT_CONFIG, ...(input as Partial<DriftConfig>) };
  const errors: string[] = [];

  if (typeof merged.target !== "string" || !URL.canParse(merged.target)) {
    errors.push('"target" must be a URL like "http://localhost:5000"');
  } else if (!/^https?:$/.test(new URL(merged.target).protocol)) {
    errors.push('"target" must use http or https');
  }
  if (!isPositiveInt(merged.port) || merged.port > 65535) errors.push('"port" must be an integer 1-65535');
  if (merged.mongoUri !== undefined && (typeof merged.mongoUri !== "string" || !/^mongodb(\+srv)?:\/\//.test(merged.mongoUri))) {
    errors.push('"mongoUri" must start with mongodb:// or mongodb+srv://');
  }
  for (const key of ["learningSamples", "maxBodyBytes", "sampleRate", "maxQueueLength", "flushIntervalMs"] as const) {
    if (!isPositiveInt(merged[key])) errors.push(`"${key}" must be a positive integer`);
  }
  if (typeof merged.dashboardDir !== "string") errors.push('"dashboardDir" must be a folder path');
  for (const key of ["reportNewFields", "changeOrigin"] as const) {
    if (typeof merged[key] !== "boolean") errors.push(`"${key}" must be true or false`);
  }
  if (
    !Array.isArray(merged.pathRules) ||
    !merged.pathRules.every((r) => typeof r?.pattern === "string" && typeof r?.placeholder === "string")
  ) {
    errors.push('"pathRules" must be a list of { "pattern": string, "placeholder": string }');
  }

  if (errors.length > 0) throw new Error(`Invalid config:\n  - ${errors.join("\n  - ")}`);
  return merged as DriftConfig;
}

/**
 * Read drift.config.json (if present), apply env overrides, validate.
 * Env vars make Docker setups easy: DRIFT_TARGET, DRIFT_PORT, DRIFT_MONGO_URI.
 */
export function loadConfig(file = "drift.config.json", env: NodeJS.ProcessEnv = process.env): DriftConfig {
  const fromFile: Record<string, unknown> = existsSync(file)
    ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>)
    : {};
  if (env.DRIFT_TARGET) fromFile.target = env.DRIFT_TARGET;
  if (env.DRIFT_PORT) fromFile.port = Number(env.DRIFT_PORT);
  if (env.DRIFT_MONGO_URI) fromFile.mongoUri = env.DRIFT_MONGO_URI;
  return resolveConfig(fromFile);
}
