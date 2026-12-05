import { loadConfig } from "./config.js";
import { createDrift } from "./drift.js";
import { consoleLogger as logger } from "./logger.js";

// Usage: node dist/src/index.js [path/to/drift.config.json]
const config = loadConfig(process.argv[2]);
const drift = createDrift(config);
const { port } = await drift.start();

logger.info(`listening on http://localhost:${port}, proxying to ${config.target}`);
logger.info(`learning each endpoint from its first ${config.learningSamples} JSON responses`);
if (!config.mongoUri) logger.info("no mongoUri configured: running in memory only");

// Ctrl+C locally, or `docker stop`: finish what we're doing before exiting.
let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info(`${signal} received, shutting down`);
  try {
    await drift.stop();
    process.exit(0);
  } catch (err) {
    logger.error("error during shutdown", err);
    process.exit(1);
  }
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
