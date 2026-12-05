import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fingerprint } from "../../src/core/fingerprint.js";
import type { DriftFinding } from "../../src/core/types.js";
import { recordFinding, resolveEvent } from "../../src/storage/events.js";
import { TestMongo } from "../helpers/mongo.js";

const mongo = new TestMongo();
beforeAll(() => mongo.start());
afterAll(() => mongo.stop());

const KEY = "GET /users/:id 200";
const ageIsString: DriftFinding = { kind: "type_changed", severity: "breaking", path: "$.age", expected: "number", actual: "string" };
const nameMissing: DriftFinding = { kind: "field_missing", severity: "breaking", path: "$.name", expected: "string", actual: "missing" };

describe("fingerprint", () => {
  it("is the same for the same problem and different otherwise", () => {
    expect(fingerprint(KEY, ageIsString)).toBe(fingerprint(KEY, { ...ageIsString }));
    expect(fingerprint(KEY, ageIsString)).not.toBe(fingerprint(KEY, nameMissing));
    expect(fingerprint(KEY, ageIsString)).not.toBe(fingerprint("GET /other 200", ageIsString));
    expect(fingerprint(KEY, ageIsString)).not.toBe(fingerprint(KEY, { ...ageIsString, actual: "boolean" }));
  });
});

describe("recordFinding (dedupe)", () => {
  it("creates one event, then counts repeats on it", async () => {
    const database = await mongo.freshDatabase();
    const t1 = new Date("2026-01-01T10:00:00Z");
    const t2 = new Date("2026-01-01T10:05:00Z");

    const first = await recordFinding(database.models, KEY, ageIsString, false, t1);
    const second = await recordFinding(database.models, KEY, ageIsString, false, t2);
    const third = await recordFinding(database.models, KEY, ageIsString, false, t2);

    expect(first.isNew).toBe(true);
    expect(second.isNew).toBe(false);
    expect(third.isNew).toBe(false);
    expect(third.event).toMatchObject({
      ...ageIsString,
      endpointKey: KEY,
      fingerprint: fingerprint(KEY, ageIsString),
      occurrenceCount: 3,
      firstSeenAt: t1,
      lastSeenAt: t2,
      resolved: false,
      usedByClient: false,
    });
    expect(await database.models.DriftEvent.countDocuments()).toBe(1);
    await database.close();
  });

  it("keeps different problems as separate events", async () => {
    const database = await mongo.freshDatabase();
    await recordFinding(database.models, KEY, ageIsString);
    await recordFinding(database.models, KEY, nameMissing);
    await recordFinding(database.models, "GET /products/:id 200", ageIsString);
    expect(await database.models.DriftEvent.countDocuments()).toBe(3);
    await database.close();
  });

  it("still produces one event when many writes race", async () => {
    const database = await mongo.freshDatabase();
    const results = await Promise.allSettled(Array.from({ length: 20 }, () => recordFinding(database.models, KEY, ageIsString)));

    // The unique index guarantees one document no matter what. (Two upserts
    // racing to insert can make one fail with a duplicate-key error; Drift
    // avoids that by writing one finding at a time from the queue.)
    expect(await database.models.DriftEvent.countDocuments()).toBe(1);
    const succeeded = results.filter((r) => r.status === "fulfilled").length;
    const doc = await database.models.DriftEvent.findOne().lean();
    expect(doc?.occurrenceCount).toBe(succeeded);
    await database.close();
  });

  it("creates the unique fingerprint index and the feed index", async () => {
    const database = await mongo.freshDatabase();
    const indexes = await database.models.DriftEvent.listIndexes();
    expect(indexes).toContainEqual(expect.objectContaining({ key: { fingerprint: 1 }, unique: true }));
    expect(indexes).toContainEqual(expect.objectContaining({ key: { resolved: 1, lastSeenAt: -1 } }));
    await database.close();
  });
});

describe("resolveEvent", () => {
  it("marks an event resolved, and a repeat reopens it", async () => {
    const database = await mongo.freshDatabase();
    const { event } = await recordFinding(database.models, KEY, ageIsString);

    expect(await resolveEvent(database.models, event.fingerprint)).toBe(true);
    expect((await database.models.DriftEvent.findOne().lean())?.resolved).toBe(true);

    const again = await recordFinding(database.models, KEY, ageIsString);
    expect(again.isNew).toBe(false);
    expect(again.event).toMatchObject({ resolved: false, occurrenceCount: 2 });
    await database.close();
  });

  it("returns false for an unknown id", async () => {
    const database = await mongo.freshDatabase();
    expect(await resolveEvent(database.models, "nope")).toBe(false);
    await database.close();
  });
});
