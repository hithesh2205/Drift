import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DriftFinding } from "../../src/core/types.js";
import { markEventsUsed, recordFinding } from "../../src/storage/events.js";
import type { Models } from "../../src/storage/models/index.js";
import { UsageBuffer, loadUsage } from "../../src/storage/usage.js";
import { TestMongo } from "../helpers/mongo.js";

const mongo = new TestMongo();
beforeAll(() => mongo.start());
afterAll(() => mongo.stop());

const KEY = "GET /users/:id 200";

describe("UsageBuffer", () => {
  it("writes read counts in one batch and loads them back", async () => {
    const database = await mongo.freshDatabase();
    const buffer = new UsageBuffer();
    buffer.record(KEY, ["$.name", "$.age"]);
    buffer.record(KEY, ["$.name"]);
    await buffer.flush(database.models);

    const docs = await database.models.FieldUsage.find({}, { _id: 0, path: 1, readCount: 1 }).sort({ path: 1 }).lean();
    expect(docs).toEqual([
      { path: "$.age", readCount: 1 },
      { path: "$.name", readCount: 2 },
    ]);
    expect((await loadUsage(database.models)).map((u) => u.path).sort()).toEqual(["$.age", "$.name"]);
    await database.close();
  });

  it("keeps counts if a flush fails", async () => {
    const database = await mongo.freshDatabase();
    const buffer = new UsageBuffer();
    buffer.record(KEY, ["$.name"]);
    const failing = { FieldUsage: { bulkWrite: () => Promise.reject(new Error("db down")) } } as unknown as Models;
    await expect(buffer.flush(failing)).rejects.toThrow("db down");

    await buffer.flush(database.models);
    expect(await database.models.FieldUsage.findOne({ path: "$.name" }).lean()).toMatchObject({ readCount: 1 });
    await database.close();
  });
});

describe("markEventsUsed", () => {
  const ageChanged: DriftFinding = { kind: "type_changed", severity: "breaking", path: "$.age", expected: "number", actual: "string" };
  const emailMissing: DriftFinding = { kind: "field_missing", severity: "breaking", path: "$.email", expected: "string", actual: "missing" };

  it("flags open events whose path the UI turns out to read", async () => {
    const database = await mongo.freshDatabase();
    await recordFinding(database.models, KEY, ageChanged);
    await recordFinding(database.models, KEY, emailMissing);

    const changed = await markEventsUsed(database.models, KEY, (path) => path === "$.age");
    expect(changed.map((e) => e.path)).toEqual(["$.age"]);
    expect(changed[0]?.usedByClient).toBe(true);

    const docs = await database.models.DriftEvent.find({}, { _id: 0, path: 1, usedByClient: 1 }).sort({ path: 1 }).lean();
    expect(docs).toEqual([
      { path: "$.age", usedByClient: true },
      { path: "$.email", usedByClient: false },
    ]);

    // Already flagged: nothing changes the second time
    expect(await markEventsUsed(database.models, KEY, () => true)).toHaveLength(1); // only $.email is left
    await database.close();
  });

  it("recordFinding stores usedByClient", async () => {
    const database = await mongo.freshDatabase();
    const { event } = await recordFinding(database.models, KEY, ageChanged, true);
    expect(event.usedByClient).toBe(true);
    await database.close();
  });
});
