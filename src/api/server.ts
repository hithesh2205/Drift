import express from "express";
import { toContractsFile } from "../contracts/exportFile.js";
import type { ContractStore } from "../contracts/store.js";
import { describeSchema } from "../core/describe.js";
import type { Database } from "../storage/db.js";
import { listEvents, resolveEvent } from "../storage/events.js";
import type { Persistence } from "../storage/persistence.js";

export interface ApiDeps {
  store: ContractStore;
  /** Only the counters are needed, for /health. */
  queue: { size: number; dropped: number };
  persistence: Persistence;
  database: Database | null;
  learningSamples: number;
}

/**
 * Drift's own routes, mounted at /__drift so they never collide with the
 * backend's routes.
 *
 * Contract ids are endpoint keys, URL-encoded:
 *   GET /__drift/api/contracts/GET%20%2Fusers%2F%3Aid%20200
 * Event ids are fingerprints.
 */
export function createDriftRouter(deps: ApiDeps): express.Router {
  const { store, queue, persistence, database, learningSamples } = deps;
  const router = express.Router();

  router.get("/health", (_req, res) => {
    res.json({
      status: "ok",
      database: database === null ? "disabled" : database.isConnected ? "connected" : "disconnected",
      contracts: store.size,
      queuedJobs: queue.size,
      droppedJobs: queue.dropped,
    });
  });

  // --- contracts / endpoints (always from memory, work without MongoDB) ---

  router.get("/api/endpoints", (_req, res) => {
    const endpoints = store
      .list()
      .map((contract) => {
        const stats = persistence.statsFor(contract.endpointKey);
        return {
          endpointKey: contract.endpointKey,
          state: contract.state,
          sampleCount: contract.sampleCount,
          learningSamples,
          totalResponses: stats.total,
          affectedResponses: stats.affected,
          updatedAt: contract.updatedAt,
        };
      })
      .sort((a, b) => a.endpointKey.localeCompare(b.endpointKey));
    res.json(endpoints);
  });

  // Download all stable contracts as one file, for `drift check` in CI.
  // (?export=1 is accepted for readability: /api/contracts?export=1)
  router.get("/api/contracts", (_req, res) => {
    res.setHeader("Content-Disposition", 'attachment; filename="drift-contracts.json"');
    res.json(toContractsFile(store.list()));
  });

  router.get("/api/contracts/:id", (req, res) => {
    const contract = store.get(req.params.id);
    if (!contract) {
      res.status(404).json({ error: `no contract for "${req.params.id}"` });
      return;
    }
    res.json({
      endpointKey: contract.endpointKey,
      state: contract.state,
      sampleCount: contract.sampleCount,
      updatedAt: contract.updatedAt,
      shape: describeSchema(contract.schema),
    });
  });

  router.post("/api/contracts/:id/relearn", (req, res) => {
    const endpointKey = req.params.id;
    if (!store.relearn(endpointKey)) {
      res.status(404).json({ error: `no contract for "${endpointKey}"` });
      return;
    }
    persistence.contractChanged(endpointKey);
    res.json({ endpointKey, state: "learning" });
  });

  // --- drift events (stored in MongoDB) ---

  router.get("/api/events", async (req, res) => {
    if (!database?.isConnected) {
      res.status(503).json({ error: "drift events need MongoDB, which is not connected" });
      return;
    }
    const resolved = req.query.resolved === undefined ? undefined : req.query.resolved === "true";
    res.json(await listEvents(database.models, { resolved }));
  });

  router.post("/api/events/:id/resolve", async (req, res) => {
    if (!database?.isConnected) {
      res.status(503).json({ error: "drift events need MongoDB, which is not connected" });
      return;
    }
    const found = await resolveEvent(database.models, req.params.id);
    if (!found) {
      res.status(404).json({ error: "no event with that id" });
      return;
    }
    res.json({ fingerprint: req.params.id, resolved: true });
  });

  // Unknown API paths get a JSON 404, not the dashboard's index.html.
  router.use("/api", (_req, res) => {
    res.status(404).json({ error: "unknown API route" });
  });

  return router;
}
