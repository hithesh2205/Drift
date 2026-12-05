/**
 * Turn concrete request paths into endpoint templates, so /users/42 and
 * /users/97 share one contract: /users/:id
 */

/** A user rule from drift.config.json, e.g. { "pattern": "^[a-z]{2}-[A-Z]{2}$", "placeholder": ":locale" } */
export interface PathRule {
  pattern: string;
  placeholder: string;
}

export interface CompiledPathRule {
  regex: RegExp;
  placeholder: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DIGITS = /^\d+$/;
// 16+ hex chars: covers 24-char Mongo ObjectIds and hash-like IDs. Real words
// made only of a-f letters are never this long, so false positives are unlikely.
const LONG_HEX = /^[0-9a-f]{16,}$/i;

/**
 * Compile user rules once at startup (not per request).
 * Each pattern must match the whole segment, so it is wrapped in ^(?:...)$.
 * Throws on an invalid regex so a bad config fails loudly at startup.
 */
export function compileRules(rules: readonly PathRule[]): CompiledPathRule[] {
  return rules.map((rule) => ({
    regex: new RegExp(`^(?:${rule.pattern})$`),
    placeholder: rule.placeholder,
  }));
}

function normalizeSegment(segment: string, rules: readonly CompiledPathRule[]): string {
  // User rules win over built-ins, so a team can override what counts as an ID.
  for (const rule of rules) {
    if (rule.regex.test(segment)) return rule.placeholder;
  }
  if (UUID.test(segment)) return ":uuid";
  if (DIGITS.test(segment)) return ":id";
  if (LONG_HEX.test(segment)) return ":id";
  return segment;
}

/**
 * "/users/42?expand=true" -> "/users/:id"
 * Query string and fragment are dropped; empty segments (trailing or doubled
 * slashes) are ignored, so "/users/" and "/users" are the same endpoint.
 */
export function normalizePath(rawPath: string, rules: readonly CompiledPathRule[] = []): string {
  const pathOnly = rawPath.split(/[?#]/, 1)[0] ?? "";
  const segments = pathOnly
    .split("/")
    .filter((segment) => segment.length > 0)
    .map((segment) => normalizeSegment(segment, rules));
  return "/" + segments.join("/");
}

/**
 * Contract identity: method + template path + status code.
 * The status code is part of the key because a 404 body is expected to look
 * different from a 200 body; that is not drift.
 */
export function endpointKey(method: string, normalizedPath: string, statusCode: number): string {
  return `${method.toUpperCase()} ${normalizedPath} ${statusCode}`;
}
