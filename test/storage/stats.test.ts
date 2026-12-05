import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Models } from "../../src/storage/models/index.js";
import { StatsBuffer } from "../../src/storage/stats.js";
import { TestMongo } from "../helpers/mongo.js";

const mongo = new TestMongo();
beforeAll(() => mongo.start());
afterAll(() => mongo.stop());

async function statsFor(models: Models, endpointKey: string) {
  return models.EndpointStat.findOne({ endpointKey }, { _id: 0, totalResponses: 1, affectedResponses: 1 }).lean();
}

describe("StatsBuffer", () => {
  it("adds up counts in memory and writes them in one batch", async () => {
    const database = await mongo.freshDatabase();
    const buffer = new StatsBuffer();
    buffer.record("GET /a 200", false);
    buffer.record("GET /a 200", true);
    buffer.record("GET /a 200", true);
    buffer.record("GET /b 200", false);
    expect(buffer.pendingEndpoints).toBe(2);

    await buffer.flush(database.models);

    expect(buffer.pendingEndpoints).toBe(0);
    expect(await statsFor(database.models, "GET /a 200")).toEqual({ totalResponses: 3, affectedResponses: 2 });
    expect(await statsFor(database.models, "GET /b 200")).toEqual({ totalResponses: 1, affectedResponses: 0 });
    await database.close();
  });

  it("increments existing totals on later flushes", async () => {
    const database = await mongo.freshDatabase();
    const buffer = new StatsBuffer();
    buffer.record("GET /a 200", true);
    await buffer.flush(database.models);
    buffer.record("GET /a 200", false);
    await buffer.flush(database.models);
    expect(await statsFor(database.models, "GET /a 200")).toEqual({ totalResponses: 2, affectedResponses: 1 });
    await database.close();
  });

  it("keeps the counts if a flush fails, and sends them next time", async () => {
    const database = await mongo.freshDatabase();
    const buffer = new StatsBuffer();
    buffer.record("GET /a 200", true);

    const failing = { EndpointStat: { bulkWrite: () => Promise.reject(new Error("db down")) } } as unknown as Models;
    await expect(buffer.flush(failing)).rejects.toThrow("db down");

    buffer.record("GET /a 200", false); // counted while the database was down
    await buffer.flush(database.models);
    expect(await statsFor(database.models, "GET /a 200")).toEqual({ totalResponses: 2, affectedResponses: 1 });
    await database.close();
  });
});
