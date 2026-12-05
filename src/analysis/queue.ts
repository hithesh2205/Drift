import type { Logger } from "../logger.js";

export interface QueueOptions {
  /** Jobs beyond this are dropped: under overload we lose analysis, never memory or latency. */
  maxLength: number;
  logger: Logger;
}

/**
 * A small in-process queue that runs analysis jobs one at a time, after the
 * current request handling has finished.
 *
 * Why not just call analysis directly in the response handler?
 * - Latency: enqueue() only pushes to an array; the work happens on a later tick.
 * - Safety: every job runs inside try/catch, so a bug in analysis can't touch a response.
 * - Fairness: we yield to the event loop between jobs (setImmediate), so a burst
 *   of analysis can't starve proxied traffic, which shares the same thread.
 */
export class AnalysisQueue<T> {
  private readonly jobs: T[] = [];
  private running = false;
  private idleWaiters: (() => void)[] = [];
  /** Jobs rejected because the queue was full. */
  dropped = 0;

  constructor(
    private readonly handler: (job: T) => void | Promise<void>,
    private readonly options: QueueOptions,
  ) {}

  /** Returns false if the job was dropped because the queue is full. Never throws. */
  enqueue(job: T): boolean {
    if (this.jobs.length >= this.options.maxLength) {
      this.dropped++;
      return false;
    }
    this.jobs.push(job);
    if (!this.running) {
      this.running = true;
      setImmediate(() => void this.drain());
    }
    return true;
  }

  get size(): number {
    return this.jobs.length;
  }

  /** Resolves once every queued job has finished. Used by tests and shutdown. */
  idle(): Promise<void> {
    if (!this.running) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  private async drain(): Promise<void> {
    // shift() is O(n), which is fine for a queue capped at a few thousand jobs.
    let job: T | undefined;
    while ((job = this.jobs.shift()) !== undefined) {
      try {
        await this.handler(job);
      } catch (err) {
        this.options.logger.error("analysis job failed (the response was not affected)", err);
      }
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    this.running = false;
    const waiters = this.idleWaiters;
    this.idleWaiters = [];
    for (const resolve of waiters) resolve();
  }
}
