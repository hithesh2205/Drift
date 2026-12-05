import { isPathUsed } from "../core/usage.js";

/**
 * Which JSON paths the frontend has been seen reading, per endpoint.
 * Filled by usage reports from client-sdk/trackUsage.ts (and from MongoDB on startup).
 * Kept in memory so analysis can check "is this drift used by the UI?" without a database call.
 */
export class UsageStore {
  private readonly used = new Map<string, Set<string>>();

  /** Usage reports come from browsers, so cap how much one endpoint can hold. */
  constructor(private readonly maxPathsPerEndpoint = 5000) {}

  /** Record paths as read. Returns only the ones we didn't know about yet. */
  add(endpointKey: string, paths: Iterable<string>): string[] {
    let known = this.used.get(endpointKey);
    if (!known) {
      known = new Set();
      this.used.set(endpointKey, known);
    }
    const added: string[] = [];
    for (const path of paths) {
      if (known.has(path) || known.size >= this.maxPathsPerEndpoint) continue;
      known.add(path);
      added.push(path);
    }
    return added;
  }

  isUsed(endpointKey: string, findingPath: string): boolean {
    const known = this.used.get(endpointKey);
    return known ? isPathUsed(findingPath, known) : false;
  }

  pathsFor(endpointKey: string): string[] {
    return [...(this.used.get(endpointKey) ?? [])].sort();
  }
}
