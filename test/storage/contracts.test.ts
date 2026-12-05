import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ContractStore } from "../../src/contracts/store.js";
import { compare } from "../../src/core/compare.js";
import { loadContracts, saveContracts } from "../../src/storage/contracts.js";
import { TestMongo } from "../helpers/mongo.js";

const mongo = new TestMongo();
beforeAll(() => mongo.start());
afterAll(() => mongo.stop());

function learnedContract(samples: unknown[]) {
  const store = new ContractStore({ learningSamples: samples.length, compare: {} });
  let contract;
  for (const sample of samples) contract = store.observe("GET /things/:id 200", sample).contract;
  return contract!;
}

describe("contract storage", () => {
  it("round-trips a contract", async () => {
    const database = await mongo.freshDatabase();
    const contract = learnedContract([{ id: 1, tags: ["a"], user: { age: null } }, { id: 2, tags: [] }]);

    await saveContracts(database.models, [contract]);
    const [loaded] = await loadContracts(database.models);

    expect(loaded).toEqual(contract);
    await database.close();
  });

  it("handles keys MongoDB doesn't allow as field names, and prototype-ish keys", async () => {
    const database = await mongo.freshDatabase();
    const sample = JSON.parse('{"$ref": "#/x", "a.b": 1, "__proto__": {"x": 1}, "constructor": "c"}') as unknown;
    const contract = learnedContract([sample]);

    await saveContracts(database.models, [contract]);
    const [loaded] = await loadContracts(database.models);

    expect(Object.keys(loaded!.schema.properties!).sort()).toEqual(["$ref", "__proto__", "a.b", "constructor"]);
    // The restored contract still behaves: the same sample has no drift,
    // and a missing "constructor" key is still noticed.
    expect(compare(loaded!.schema, sample)).toEqual([]);
    const withoutConstructor = JSON.parse('{"$ref": "#", "a.b": 1, "__proto__": {"x": 1}}') as unknown;
    expect(compare(loaded!.schema, withoutConstructor).map((f) => f.path)).toEqual(["$.constructor"]);
    await database.close();
  });

  it("stores deeply nested shapes (deeper than MongoDB's 100-level document limit)", async () => {
    const database = await mongo.freshDatabase();
    const deep = JSON.parse("[".repeat(80) + "1" + "]".repeat(80)) as unknown;
    const contract = learnedContract([deep]);

    await saveContracts(database.models, [contract]);
    const [loaded] = await loadContracts(database.models);
    expect(loaded).toEqual(contract);
    await database.close();
  });

  it("saving again replaces the old snapshot instead of adding a second one", async () => {
    const database = await mongo.freshDatabase();
    const first = learnedContract([{ a: 1 }]);
    const second = { ...first, sampleCount: 99 };

    await saveContracts(database.models, [first]);
    await saveContracts(database.models, [second]);

    const all = await loadContracts(database.models);
    expect(all).toHaveLength(1);
    expect(all[0]?.sampleCount).toBe(99);
    await database.close();
  });

  it("creates a unique index on endpointKey", async () => {
    const database = await mongo.freshDatabase();
    const indexes = await database.models.Contract.listIndexes();
    expect(indexes).toContainEqual(expect.objectContaining({ key: { endpointKey: 1 }, unique: true }));
    await database.close();
  });
});
