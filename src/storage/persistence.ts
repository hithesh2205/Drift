import type { ContractStore, ObserveResult } from "../contracts/store.js";
import type { UsageStore } from "../contracts/usage.js";
import type { DriftEvent } from "../core/types.js";
import type { Logger } from "../logger.js";
import { saveContracts } from "./contracts.js";
import type { Database } from "./db.js";
import { markEventsUsed, recordFinding, type RecordedEvent } from "./events.js";
import { StatsBuffer, type Counts } from "./stats.js";
import { UsageBuffer, loadUsage } from "./usage.js";

/**
 * Decides what gets written to MongoDB and when ("write-behind").
 *
 * Everything here runs inside the analysis queue, after responses are sent,
 * so the proxy never waits on the database.
 *
 * - Drift events are written right away: each one may trigger a live alert,
 *   and we need the upsert result to know if it is new.
 * - Contract snapshots, stats and field usage are buffered and flushed on a timer.
 *
 * If MongoDB is down (or not configured), writes are skipped and Drift
 * carries on in memory. Buffered contracts and stats wait for the next flush.
 */
export class Persistence {
  private readonly stats = new StatsBuffer();
  private readonly usageBuffer = new UsageBuffer();
  private readonly changedContracts = new Set<string>();
  private flushTimer: NodeJS.Timeout | undefined;
  // Flushes are chained so two never run at the same time.
  private flushChain: Promise<void> = Promise.resolve();
  private warnedOffline = false;

  constructor(
    private readonly database: Database | null,
    private readonly store: ContractStore,
    private readonly usage: UsageStore,
    private readonly logger: Logger,
  ) {}

  start(flushIntervalMs: number): void {
    this.flushTimer = setInterval(() => void this.flush(), flushIntervalMs);
    this.flushTimer.unref();
  }

  /** Flush whatever is buffered and stop the timer. Used on shutdown. */
  async stop(): Promise<void> {
    clearInterval(this.flushTimer);
    await this.flush();
  }

  /** Response counts for one endpoint (all-time, read from memory). */
  statsFor(endpointKey: string): Counts {
    return this.stats.totalsFor(endpointKey);
  }

  /** Load stats and field usage saved by earlier runs. Called once when MongoDB first connects. */
  async loadSaved(): Promise<void> {
    if (!this.database) return;
    const models = this.database.models;
    this.stats.addSavedTotals(await models.EndpointStat.find().lean());
    for (const { endpointKey, path } of await loadUsage(models)) this.usage.add(endpointKey, [path]);
  }

  /**
   * The frontend reported reading these paths. Remembers them (in memory now,
   * MongoDB on the next flush) and flags any open events they make relevant.
   * Returns those events so the caller can push live updates.
   */
  async usageReported(endpointKey: string, paths: string[]): Promise<DriftEvent[]> {
    const added = this.usage.add(endpointKey, paths);
    this.usageBuffer.record(endpointKey, paths);
    if (added.length === 0 || !this.isOnline()) return [];
    return markEventsUsed(this.database!.models, endpointKey, (path) => this.usage.isUsed(endpointKey, path));
  }

  /** Remember that a contract changed; it is saved on the next flush. */
  contractChanged(endpointKey: string): void {
    this.changedContracts.add(endpointKey);
  }

  /** Called once per analyzed response. Returns the drift events it wrote. */
  async handleResult(endpointKey: string, result: ObserveResult): Promise<RecordedEvent[]> {
    if (result.status === "stabilized") {
      this.contractChanged(endpointKey);
      return [];
    }
    if (result.status !== "compared") return []; // still learning

    const hasBreaking = result.findings.some((finding) => finding.severity === "breaking");
    this.stats.record(endpointKey, hasBreaking);

    if (result.findings.length === 0 || !this.isOnline()) return [];

    // One at a time on purpose: the queue handles one response at a time too,
    // so upserts for the same fingerprint never race each other.
    const recorded: RecordedEvent[] = [];
    for (const finding of result.findings) {
      const usedByClient = this.usage.isUsed(endpointKey, finding.path);
      recorded.push(await recordFinding(this.database!.models, endpointKey, finding, usedByClient));
    }
    return recorded;
  }

  flush(): Promise<void> {
    this.flushChain = this.flushChain.then(() => this.flushNow());
    return this.flushChain;
  }

  private async flushNow(): Promise<void> {
    if (!this.isOnline()) return;
    const models = this.database!.models;

    const keys = [...this.changedContracts];
    this.changedContracts.clear();
    try {
      // Save the latest version from memory, not the one from when it changed.
      const contracts = keys.map((key) => this.store.get(key)).filter((c) => c !== undefined);
      await saveContracts(models, contracts);
    } catch (err) {
      keys.forEach((key) => this.changedContracts.add(key)); // try again next time
      this.logger.error("saving contracts failed", err);
    }

    try {
      await this.stats.flush(models);
    } catch (err) {
      this.logger.error("saving endpoint stats failed", err);
    }

    try {
      await this.usageBuffer.flush(models);
    } catch (err) {
      this.logger.error("saving field usage failed", err);
    }
  }

  /** True if we can write now. Logs once when we go offline, not on every response. */
  private isOnline(): boolean {
    if (this.database?.isConnected) {
      this.warnedOffline = false;
      return true;
    }
    if (this.database && !this.warnedOffline) {
      this.warnedOffline = true;
      this.logger.warn("MongoDB not connected: drift events are only logged until it is back");
    }
    return false;
  }
}
