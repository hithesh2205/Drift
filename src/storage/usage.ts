import type { Models } from "./models/index.js";

/**
 * Field-usage reports, buffered in memory and written in batches
 * (same idea as StatsBuffer: one bulkWrite every few seconds, not one write per report).
 */
export class UsageBuffer {
  /** endpointKey -> path -> how many reports included it since the last flush */
  private pending = new Map<string, Map<string, number>>();
  private lastReadAt = new Date(0);

  record(endpointKey: string, paths: Iterable<string>, now = new Date()): void {
    for (const path of paths) this.addCount(endpointKey, path, 1);
    this.lastReadAt = now;
  }

  async flush(models: Models): Promise<void> {
    if (this.pending.size === 0) return;
    const batch = this.pending;
    const lastReadAt = this.lastReadAt;
    this.pending = new Map();

    const operations = [...batch].flatMap(([endpointKey, counts]) =>
      [...counts].map(([path, n]) => ({
        updateOne: {
          filter: { endpointKey, path },
          update: { $inc: { readCount: n }, $max: { lastReadAt } },
          upsert: true,
        },
      })),
    );

    try {
      await models.FieldUsage.bulkWrite(operations);
    } catch (err) {
      // Put the counts back so they go out with the next flush.
      for (const [endpointKey, counts] of batch) {
        for (const [path, n] of counts) this.addCount(endpointKey, path, n);
      }
      throw err;
    }
  }

  private addCount(endpointKey: string, path: string, n: number): void {
    let counts = this.pending.get(endpointKey);
    if (!counts) {
      counts = new Map();
      this.pending.set(endpointKey, counts);
    }
    counts.set(path, (counts.get(path) ?? 0) + n);
  }
}

/** Every path any frontend has reported reading, for loading into memory on startup. */
export async function loadUsage(models: Models): Promise<{ endpointKey: string; path: string }[]> {
  return models.FieldUsage.find({}, { _id: 0, endpointKey: 1, path: 1 }).lean();
}
