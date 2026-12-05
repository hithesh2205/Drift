import { MongoMemoryServer } from "mongodb-memory-server";
import { silentLogger, type Logger } from "../../src/logger.js";
import { Database } from "../../src/storage/db.js";

/**
 * One in-memory MongoDB per test file. Each test gets its own database name,
 * so tests never see each other's data.
 */
export class TestMongo {
  private server: MongoMemoryServer | undefined;
  private counter = 0;

  async start(port?: number): Promise<void> {
    this.server = await MongoMemoryServer.create(port ? { instance: { port } } : {});
  }

  async stop(): Promise<void> {
    await this.server?.stop();
  }

  /** A connection string for a fresh, empty database. */
  freshUri(): string {
    if (!this.server) throw new Error("TestMongo not started");
    return this.server.getUri(`drift-test-${++this.counter}`);
  }

  /** A connected Database on a fresh, empty database. */
  async freshDatabase(logger: Logger = silentLogger): Promise<Database> {
    const database = new Database(this.freshUri(), logger);
    await database.connect();
    if (!database.isConnected) throw new Error("test database did not connect");
    return database;
  }
}

/** Poll until a condition is true (for things that happen in the background). */
export async function eventually(check: () => boolean | Promise<boolean>, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error("condition not met in time");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
