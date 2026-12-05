import { existsSync } from "node:fs";
import path from "node:path";
import express from "express";

/**
 * Serves the built React dashboard (dashboard-ui/dist) under /__drift/.
 *
 * It is a single-page app, so any path that isn't a real file falls back to
 * index.html and the app decides what to show.
 */
export function createDashboardRouter(distDir: string): express.Router {
  const router = express.Router();
  const indexFile = path.resolve(distDir, "index.html");

  if (!existsSync(indexFile)) {
    router.get("/{*rest}", (_req, res) => {
      res.type("text/plain").send("The dashboard is not built yet. Run: npm run build:ui");
    });
    return router;
  }

  router.use(express.static(path.resolve(distDir)));
  router.get("/{*rest}", (_req, res) => res.sendFile(indexFile));
  return router;
}
