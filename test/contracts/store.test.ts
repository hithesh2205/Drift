import { describe, expect, it } from "vitest";
import { ContractStore } from "../../src/contracts/store.js";

const KEY = "GET /users/:id 200";

function storeWith(learningSamples: number, reportNewFields = false): ContractStore {
  return new ContractStore({ learningSamples, compare: { reportNewFields } });
}

describe("ContractStore", () => {
  it("learns for N samples, then becomes stable", () => {
    const store = storeWith(3);
    expect(store.observe(KEY, { age: 1 }).status).toBe("learning");
    expect(store.observe(KEY, { age: 2 }).status).toBe("learning");
    const third = store.observe(KEY, { age: 3 });
    expect(third.status).toBe("stabilized");
    expect(third.contract).toMatchObject({ state: "stable", sampleCount: 3, source: "inferred" });
  });

  it("raises no findings while learning, even for odd samples", () => {
    const store = storeWith(3);
    store.observe(KEY, { age: 1 });
    const result = store.observe(KEY, { age: "weird" });
    expect(result.status).toBe("learning");
  });

  it("compares (and stops learning) once stable", () => {
    const store = storeWith(2);
    store.observe(KEY, { age: 1 });
    store.observe(KEY, { age: 2 });

    const drifted = store.observe(KEY, { age: "3" });
    expect(drifted.status).toBe("compared");
    if (drifted.status !== "compared") throw new Error("unreachable");
    expect(drifted.findings).toHaveLength(1);
    expect(drifted.findings[0]).toMatchObject({ kind: "type_changed", path: "$.age" });

    // The drifted sample was not merged in: the same drift is still reported.
    const again = store.observe(KEY, { age: "4" });
    expect(again.status === "compared" && again.findings.length).toBe(1);
    expect(store.get(KEY)?.sampleCount).toBe(2);
  });

  it("passes reportNewFields through to compare", () => {
    const store = storeWith(1, true);
    store.observe(KEY, { age: 1 });
    const result = store.observe(KEY, { age: 1, email: "x" });
    expect(result.status === "compared" && result.findings[0]?.kind).toBe("new_field");
  });

  it("keeps endpoints separate", () => {
    const store = storeWith(1);
    store.observe("GET /a 200", { x: 1 });
    store.observe("GET /b 200", { y: "s" });
    expect(store.size).toBe(2);
    const result = store.observe("GET /b 200", { y: "t" });
    expect(result.status === "compared" && result.findings).toEqual([]);
  });

  it("relearn resets an endpoint to learning", () => {
    const store = storeWith(2);
    store.observe(KEY, { age: 1 });
    store.observe(KEY, { age: 2 });
    expect(store.relearn(KEY)).toBe(true);
    expect(store.get(KEY)).toMatchObject({ state: "learning", sampleCount: 0 });

    // The new shape is now learned as normal
    store.observe(KEY, { age: "1" });
    store.observe(KEY, { age: "2" });
    const result = store.observe(KEY, { age: "3" });
    expect(result.status === "compared" && result.findings).toEqual([]);
  });

  it("relearn returns false for unknown endpoints", () => {
    expect(storeWith(2).relearn("GET /nope 200")).toBe(false);
  });

  it("never mutates a contract it already handed out", () => {
    const store = storeWith(3);
    const first = store.observe(KEY, { age: 1 }).contract;
    store.observe(KEY, { age: 2, name: "x" });
    expect(first.sampleCount).toBe(1);
    expect(first.schema.properties?.name).toBeUndefined();
  });

  it("load() adds contracts, e.g. from a database", () => {
    const source = storeWith(1);
    source.observe(KEY, { age: 1 });
    const target = storeWith(1);
    target.load(source.list());
    const result = target.observe(KEY, { age: null });
    expect(result.status === "compared" && result.findings[0]?.kind).toBe("became_nullable");
  });
});
