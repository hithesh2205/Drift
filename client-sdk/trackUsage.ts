/**
 * Drift client SDK: tells Drift which response fields your frontend actually reads.
 *
 * Copy this file into your frontend (no dependencies). Then wrap parsed responses:
 *
 *   configureDriftUsage({ driftUrl: "http://localhost:4000" });
 *   const user = trackUsage("/users/42", await res.json());
 *   render(user.name, user.address.city);   // Drift now knows $.name and $.address.city are used
 *
 * With that, Drift can say "this breaking change hits a field your UI reads"
 * instead of alerting equally on every change.
 *
 * Only field paths are sent (like "$.address.city"), never values.
 */

export interface DriftUsageOptions {
  /** Where Drift runs. Empty string = same origin as the page. */
  driftUrl: string;
  /** How often collected paths are sent, in ms. */
  flushIntervalMs: number;
  /** How to send a report. Defaults to fetch; replaceable for tests. */
  send: (url: string, body: string) => Promise<unknown>;
}

const defaultSend = (url: string, body: string) =>
  // keepalive lets the request finish even if the page is being closed
  fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true });

let options: DriftUsageOptions = { driftUrl: "", flushIntervalMs: 5000, send: defaultSend };

/** endpoint -> paths read but not sent yet */
const pending = new Map<string, Set<string>>();
/** "endpoint path" pairs already sent, so each is reported once per page load */
const reported = new Set<string>();
let flushTimer: ReturnType<typeof setTimeout> | undefined;

export function configureDriftUsage(changes: Partial<DriftUsageOptions>): void {
  options = { ...options, ...changes };
}

/**
 * Returns `data` wrapped so that reading a field records its path.
 * It behaves exactly like the original data otherwise.
 *
 * @param endpoint the URL you fetched ("/users/42") or an endpoint key ("GET /users/:id 200")
 */
export function trackUsage<T>(endpoint: string, data: T): T {
  if (data === null || typeof data !== "object") return data;
  return wrap(data, "$", endpoint, new WeakMap()) as T;
}

/** Send whatever has been collected now (also runs on a timer). Never throws. */
export async function flushUsage(): Promise<void> {
  clearTimeout(flushTimer);
  flushTimer = undefined;
  if (pending.size === 0) return;

  const reports = [...pending].map(([endpoint, paths]) => ({ endpoint, paths: [...paths] }));
  pending.clear();
  try {
    await options.send(`${options.driftUrl}/__drift/api/usage`, JSON.stringify({ reports }));
  } catch {
    // Drift is optional for the app. Forget these so they get reported again next time they're read.
    for (const { endpoint, paths } of reports) for (const path of paths) reported.delete(`${endpoint} ${path}`);
  }
}

/** Forget everything (mainly for tests). */
export function resetUsageTracking(): void {
  clearTimeout(flushTimer);
  flushTimer = undefined;
  pending.clear();
  reported.clear();
}

// ---------------------------------------------------------------------------

// Must match Drift's server-side path format exactly (src/core/compare.ts).
const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
function childPath(parent: string, key: string): string {
  return IDENTIFIER.test(key) ? `${parent}.${key}` : `${parent}[${JSON.stringify(key)}]`;
}

function record(endpoint: string, path: string): void {
  const id = `${endpoint} ${path}`;
  if (reported.has(id)) return;
  reported.add(id);

  let paths = pending.get(endpoint);
  if (!paths) {
    paths = new Set();
    pending.set(endpoint, paths);
  }
  paths.add(path);
  flushTimer ??= setTimeout(() => void flushUsage(), options.flushIntervalMs);
}

/**
 * Wrap an object or array in a Proxy whose `get` records the path being read.
 * Nested objects are wrapped lazily, only when they are read.
 * The cache keeps identity stable (data.user === data.user), which matters for
 * things like React's memo comparisons.
 */
function wrap(target: object, path: string, endpoint: string, cache: WeakMap<object, object>): object {
  const cached = cache.get(target);
  if (cached) return cached;

  const isArray = Array.isArray(target);
  const proxy = new Proxy(target, {
    get(obj, key, receiver) {
      const value: unknown = Reflect.get(obj, key, receiver);

      // Only real data fields count: not methods like .map, not .length, not symbols.
      if (typeof key !== "string" || !Object.hasOwn(obj, key)) return value;
      if (isArray && !/^\d+$/.test(key)) return value;

      // Every array element shares one path, like on the server: $.items[*].id
      const valuePath = isArray ? `${path}[*]` : childPath(path, key);
      record(endpoint, valuePath);

      if (value === null || typeof value !== "object") return value;
      // A Proxy may not hand out a different object for a frozen property
      // (e.g. data from a state library that freezes it). Return it unwrapped then.
      const descriptor = Object.getOwnPropertyDescriptor(obj, key);
      if (descriptor && !descriptor.configurable && !descriptor.writable) return value;
      return wrap(value, valuePath, endpoint, cache);
    },
  });
  cache.set(target, proxy);
  return proxy;
}
