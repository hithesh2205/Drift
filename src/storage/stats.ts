import type { Models } from "./models/index.js";

export interface Counts {
  total: number;
  affected: number;
}

function add(map: Map<string, Counts>, endpointKey: string, total: number, affected: number): void {
  const current = map.get(endpointKey) ?? { total: 0, affected: 0 };
  map.set(endpointKey, { total: current.total + total, affected: current.affected + affected });
}

/**
 * Per-endpoint response counters, kept in memory and written in batches.
 *
 * Writing to MongoDB once per response would mean thousands of tiny writes
 * per second under load. Instead we add up counts here and send them every
 * few seconds as one bulkWrite of $inc operations.
 *
 * Two maps:
 *  - pending: counted but not yet written to MongoDB
 *  - totals:  all-time counts, so the dashboard can read them from memory
 */
export class StatsBuffer {
  private pending = new Map<string, Counts>();
  private readonly totals = new Map<string, Counts>();

  /** Count one response checked against a stable contract. */
  record(endpointKey: string, affected: boolean): void {
    add(this.pending, endpointKey, 1, affected ? 1 : 0);
    add(this.totals, endpointKey, 1, affected ? 1 : 0);
  }

  /**
   * Add totals saved by earlier runs (called once, when MongoDB connects).
   * Anything counted before that is still in `pending`, not in MongoDB, so adding is correct.
   */
  addSavedTotals(saved: { endpointKey: string; totalResponses: number; affectedResponses: number }[]): void {
    for (const s of saved) add(this.totals, s.endpointKey, s.totalResponses, s.affectedResponses);
  }

  totalsFor(endpointKey: string): Counts {
    return this.totals.get(endpointKey) ?? { total: 0, affected: 0 };
  }

  get pendingEndpoints(): number {
    return this.pending.size;
  }

  async flush(models: Models): Promise<void> {
    if (this.pending.size === 0) return;

    // Swap in a fresh map first, so responses counted while we wait for
    // MongoDB go into the next batch instead of getting lost.
    const batch = this.pending;
    this.pending = new Map();

    try {
      await models.EndpointStat.bulkWrite(
        [...batch].map(([endpointKey, counts]) => ({
          updateOne: {
            filter: { endpointKey },
            update: { $inc: { totalResponses: counts.total, affectedResponses: counts.affected } },
            upsert: true,
          },
        })),
      );
    } catch (err) {
      // Put the counts back so they go out with the next flush.
      for (const [endpointKey, counts] of batch) add(this.pending, endpointKey, counts.total, counts.affected);
      throw err;
    }
  }
}
