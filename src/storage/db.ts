import mongoose from "mongoose";
import type { Logger } from "../logger.js";
import { createIndexes, createModels, type Models } from "./models/index.js";

/**
 * Owns the MongoDB connection.
 *
 * MongoDB is optional at runtime: if it is down when Drift starts, Drift runs
 * in memory and keeps retrying in the background. Nothing here ever throws
 * into the caller; failures are logged.
 */
export class Database {
  readonly connection: mongoose.Connection;
  readonly models: Models;
  private retryTimer: NodeJS.Timeout | undefined;
  private closed = false;
  private readonly onConnectedCallbacks: (() => Promise<void>)[] = [];

  constructor(
    private readonly uri: string,
    private readonly logger: Logger,
    private readonly retryDelayMs = 10_000,
  ) {
    this.connection = mongoose.createConnection();
    this.models = createModels(this.connection);

    // After the first successful connect, the driver reconnects on its own.
    this.connection.on("disconnected", () => {
      if (!this.closed) this.logger.warn("lost connection to MongoDB; continuing in memory");
    });
    this.connection.on("reconnected", () => this.logger.info("reconnected to MongoDB"));
  }

  get isConnected(): boolean {
    return this.connection.readyState === mongoose.ConnectionStates.connected;
  }

  /** Run something every time the first connection succeeds (e.g. load contracts). */
  onConnected(callback: () => Promise<void>): void {
    this.onConnectedCallbacks.push(callback);
  }

  /** Try to connect once. On failure, schedule a retry and return normally. */
  async connect(): Promise<void> {
    if (this.closed) return;
    try {
      await this.connection.openUri(this.uri, {
        // Fail fast instead of hanging; we have a memory-only fallback.
        serverSelectionTimeoutMS: 3000,
        // Without this, Mongoose queues operations while disconnected and the
        // queue grows forever. We'd rather check isConnected and skip.
        bufferCommands: false,
        autoIndex: false,
      });
      await createIndexes(this.models);
      this.logger.info("connected to MongoDB");
      for (const callback of this.onConnectedCallbacks) await callback();
    } catch (err) {
      this.logger.warn(`MongoDB unavailable (${(err as Error).message}); running in memory, retrying in ${this.retryDelayMs / 1000}s`);
      // close() so the next openUri() starts clean
      await this.connection.close().catch(() => {});
      this.retryTimer = setTimeout(() => void this.connect(), this.retryDelayMs);
      this.retryTimer.unref(); // a pending retry shouldn't keep the process alive
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    clearTimeout(this.retryTimer);
    await this.connection.close();
  }
}
