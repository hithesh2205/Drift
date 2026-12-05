import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { createAnalyzer, type AnalysisJob, type AnalyzerDeps } from "./analysis/analyze.js";
import { AnalysisQueue } from "./analysis/queue.js";
import { createDashboardRouter } from "./api/dashboard.js";
import { createDriftRouter } from "./api/server.js";
import { createUsageRouter } from "./api/usage.js";
import { Broadcaster } from "./api/ws.js";
import type { DriftConfig } from "./config.js";
import { ContractStore } from "./contracts/store.js";
import { UsageStore } from "./contracts/usage.js";
import { compileRules } from "./core/normalizePath.js";
import { consoleLogger, type Logger } from "./logger.js";
import { createProxyHandler } from "./proxy/proxy.js";
import { loadContracts } from "./storage/contracts.js";
import { Database } from "./storage/db.js";
import { Persistence } from "./storage/persistence.js";

export interface DriftDeps {
  logger?: Logger;
  /** Replace the analyzer (tests use this to inject failures). */
  analyze?: (job: AnalysisJob) => void | Promise<void>;
  /** Called after each analyzed response, after persistence. */
  onResult?: AnalyzerDeps["onResult"];
}

export interface Drift {
  app: express.Express;
  store: ContractStore;
  queue: AnalysisQueue<AnalysisJob>;
  persistence: Persistence;
  database: Database | null;
  broadcaster: Broadcaster;
  /** Connect to MongoDB (if configured), then start listening. Port 0 picks a free port. */
  start(port?: number): Promise<{ server: http.Server; port: number }>;
  /** Graceful shutdown: stop accepting, finish analysis, flush writes, close MongoDB. */
  stop(): Promise<void>;
}

/** How long shutdown waits for queued analysis before giving up on it. */
const SHUTDOWN_ANALYSIS_TIMEOUT_MS = 5000;

/** Builds every piece of Drift and wires them together. */
export function createDrift(config: DriftConfig, deps: DriftDeps = {}): Drift {
  const logger = deps.logger ?? consoleLogger;

  // --- state and storage ---
  const store = new ContractStore({
    learningSamples: config.learningSamples,
    compare: { reportNewFields: config.reportNewFields },
  });
  const database = config.mongoUri ? new Database(config.mongoUri, logger) : null;
  const usage = new UsageStore();
  const persistence = new Persistence(database, store, usage, logger);
  const broadcaster = new Broadcaster();

  database?.onConnected(async () => {
    const saved = await loadContracts(database.models);
    store.load(saved);
    await persistence.loadSaved();
    logger.info(`loaded ${saved.length} contract(s) from MongoDB`);
  });

  // --- analysis (runs off the request path) ---
  const rules = compileRules(config.pathRules);
  const analyze =
    deps.analyze ??
    createAnalyzer({
      store,
      rules,
      maxBodyBytes: config.maxBodyBytes,
      logger,
      onResult: async (endpointKey, result) => {
        // 1. save, 2. tell the dashboards
        const recorded = await persistence.handleResult(endpointKey, result);
        for (const { event, isNew } of recorded) {
          if (isNew) broadcaster.newEvent(event);
          else broadcaster.updatedEvent(event);
        }
        if (result.status === "stabilized") broadcaster.contractStable(result.contract);
        await deps.onResult?.(endpointKey, result);
      },
    });
  const queue = new AnalysisQueue<AnalysisJob>(analyze, { maxLength: config.maxQueueLength, logger });

  // --- HTTP ---
  const app = express();
  // Express would otherwise add an X-Powered-By header to every proxied response.
  app.disable("x-powered-by");
  app.use(
    "/__drift/api/usage",
    createUsageRouter({
      rules,
      onUsage: async (endpointKey, paths) => {
        const nowUsed = await persistence.usageReported(endpointKey, paths);
        for (const event of nowUsed) broadcaster.updatedEvent(event);
      },
    }),
  );
  app.use("/__drift", createDriftRouter({ store, queue, persistence, database, learningSamples: config.learningSamples }));
  app.use("/__drift", createDashboardRouter(config.dashboardDir));
  // Everything else goes to the backend. No body parser runs before this,
  // so request bodies stream through untouched.
  const proxy = createProxyHandler({
    target: config.target,
    changeOrigin: config.changeOrigin,
    maxBodyBytes: config.maxBodyBytes,
    sampleRate: config.sampleRate,
    logger,
    onResponseCopied: (job) => {
      queue.enqueue(job);
    },
  });
  app.use(proxy);

  let server: http.Server | undefined;

  return {
    app,
    store,
    queue,
    persistence,
    database,
    broadcaster,

    async start(port = config.port) {
      // Never throws: if MongoDB is down we start in memory and retry later.
      await database?.connect();
      persistence.start(config.flushIntervalMs);
      server = http.createServer(app);
      broadcaster.attach(server);
      await new Promise<void>((resolve, reject) => {
        server!.once("error", reject);
        server!.listen(port, resolve);
      });
      return { server, port: (server.address() as AddressInfo).port };
    },

    async stop() {
      await broadcaster.close(); // open WebSockets would otherwise keep the server from closing
      if (server) await closeServer(server);
      proxy.close(); // idle keep-alive connections to the backend
      await waitAtMost(queue.idle(), SHUTDOWN_ANALYSIS_TIMEOUT_MS);
      await persistence.stop();
      await database?.close();
    },
  };
}

/** Stop accepting connections and wait for in-flight requests to finish. */
function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
    // Idle keep-alive connections would otherwise hold close() open.
    server.closeIdleConnections();
  });
}

function waitAtMost(promise: Promise<void>, ms: number): Promise<void> {
  return Promise.race([promise, new Promise<void>((resolve) => setTimeout(resolve, ms).unref())]);
}
