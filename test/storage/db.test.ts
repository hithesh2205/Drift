import { describe, expect, it, vi } from "vitest";
import { silentLogger, type Logger } from "../../src/logger.js";
import { Database } from "../../src/storage/db.js";
import { unusedPort } from "../helpers/http.js";
import { TestMongo, eventually } from "../helpers/mongo.js";

describe("Database", () => {
  it("does not throw when MongoDB is unreachable; it warns and stays disconnected", async () => {
    const logger: Logger = { ...silentLogger, warn: vi.fn() };
    const database = new Database(`mongodb://127.0.0.1:${await unusedPort()}/drift`, logger);

    await expect(database.connect()).resolves.toBeUndefined();
    expect(database.isConnected).toBe(false);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("MongoDB unavailable"));
    await database.close();
  });

  it("keeps retrying and connects once MongoDB comes up", async () => {
    const port = await unusedPort();
    const onConnected = vi.fn(async () => {});
    const database = new Database(`mongodb://127.0.0.1:${port}/drift`, silentLogger, 200);
    database.onConnected(onConnected);

    await database.connect();
    expect(database.isConnected).toBe(false);

    const mongo = new TestMongo();
    await mongo.start(port);
    try {
      await eventually(() => database.isConnected, 20_000);
      await eventually(() => onConnected.mock.calls.length === 1);
    } finally {
      await database.close();
      await mongo.stop();
    }
  });
});
