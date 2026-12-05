import { describe, expect, it } from "vitest";
import { compare } from "../../src/core/compare.js";
import { infer } from "../../src/core/infer.js";
import { emptyNode, merge } from "../../src/core/merge.js";
import type { SchemaNode } from "../../src/core/types.js";
import { randomJson, seededRandom } from "../helpers/randomJson.js";

function learn(samples: unknown[]): SchemaNode {
  return samples.map((s) => infer(s)).reduce(merge, emptyNode());
}

const user = { id: 42, name: "Asha", age: 28 };
const userContract = learn([user, { id: 7, name: "Ravi", age: 31 }]);

describe("compare: no drift", () => {
  it("accepts a matching sample", () => {
    expect(compare(userContract, { id: 1, name: "X", age: 50 })).toEqual([]);
  });

  it("returns nothing for an empty contract", () => {
    expect(compare(emptyNode(), { anything: true })).toEqual([]);
  });

  it("accepts any member of a union", () => {
    const contract = learn([{ v: 1 }, { v: "1" }]);
    expect(compare(contract, { v: 2 })).toEqual([]);
    expect(compare(contract, { v: "2" })).toEqual([]);
  });

  it("accepts null where null was seen during learning", () => {
    const contract = learn([{ age: 28 }, { age: null }]);
    expect(compare(contract, { age: null })).toEqual([]);
  });

  it("accepts a missing optional field", () => {
    const contract = learn([{ id: 1, nickname: "x" }, { id: 2 }]);
    expect(compare(contract, { id: 3 })).toEqual([]);
  });

  it("ignores unknown fields by default", () => {
    expect(compare(userContract, { ...user, email: "a@b.c" })).toEqual([]);
  });
});

describe("compare: drift table", () => {
  it("type_changed: number became string", () => {
    expect(compare(userContract, { ...user, age: "28" })).toEqual([
      { kind: "type_changed", severity: "breaking", path: "$.age", expected: "number", actual: "string" },
    ]);
  });

  it("type_changed: shows the full union as expected", () => {
    const contract = learn([{ v: 1 }, { v: "1" }]);
    expect(compare(contract, { v: true })).toEqual([
      { kind: "type_changed", severity: "breaking", path: "$.v", expected: "string | number", actual: "boolean" },
    ]);
  });

  it("type_changed: at the root", () => {
    expect(compare(userContract, [user])).toEqual([
      { kind: "type_changed", severity: "breaking", path: "$", expected: "object", actual: "array" },
    ]);
  });

  it("field_missing: a required field is absent", () => {
    const { age: _age, ...withoutAge } = user;
    expect(compare(userContract, withoutAge)).toEqual([
      { kind: "field_missing", severity: "breaking", path: "$.age", expected: "number", actual: "missing" },
    ]);
  });

  it("field_missing + nothing else when a field is renamed (new_field off)", () => {
    const { name, ...rest } = user;
    expect(compare(userContract, { ...rest, fullName: name })).toEqual([
      { kind: "field_missing", severity: "breaking", path: "$.name", expected: "string", actual: "missing" },
    ]);
  });

  it("became_nullable: null where the contract never saw null", () => {
    expect(compare(userContract, { ...user, age: null })).toEqual([
      { kind: "became_nullable", severity: "breaking", path: "$.age", expected: "number", actual: "null" },
    ]);
  });

  it("new_field: reported as info when enabled", () => {
    expect(compare(userContract, { ...user, email: "a@b.c" }, { reportNewFields: true })).toEqual([
      { kind: "new_field", severity: "info", path: "$.email", expected: "absent", actual: "string" },
    ]);
  });

  it("a rename with new_field enabled gives both findings", () => {
    const { name, ...rest } = user;
    const findings = compare(userContract, { ...rest, fullName: name }, { reportNewFields: true });
    expect(findings.map((f) => f.kind).sort()).toEqual(["field_missing", "new_field"]);
  });
});

describe("compare: nesting and arrays", () => {
  const order = { id: 1, customer: { name: "Asha", address: { city: "Pune" } }, items: [{ sku: "A", qty: 1 }] };
  const orderContract = learn([order, { ...order, items: [{ sku: "B", qty: 2 }, { sku: "C", qty: 3 }] }]);

  it("finds drift deep inside nested objects", () => {
    const sample = { ...order, customer: { name: "Asha", address: { city: 411001 } } };
    expect(compare(orderContract, sample)).toEqual([
      { kind: "type_changed", severity: "breaking", path: "$.customer.address.city", expected: "string", actual: "number" },
    ]);
  });

  it("checks every array element, not just the first", () => {
    const sample = { ...order, items: [{ sku: "A", qty: 1 }, { sku: "B", qty: 1 }, { sku: "C", qty: "1" }] };
    expect(compare(orderContract, sample)).toEqual([
      { kind: "type_changed", severity: "breaking", path: "$.items[*].qty", expected: "number", actual: "string" },
    ]);
  });

  it("reports the same problem in many elements once", () => {
    const sample = { ...order, items: Array.from({ length: 100 }, () => ({ sku: "A", qty: null })) };
    expect(compare(orderContract, sample)).toHaveLength(1);
  });

  it("reports different problems in different elements separately", () => {
    const sample = { ...order, items: [{ sku: "A", qty: "1" }, { sku: "B" }] };
    expect(compare(orderContract, sample).map((f) => f.kind).sort()).toEqual(["field_missing", "type_changed"]);
  });

  it("accepts an empty array where items were learned", () => {
    expect(compare(orderContract, { ...order, items: [] })).toEqual([]);
  });

  it("does not check elements if learning only saw empty arrays", () => {
    const contract = learn([{ tags: [] }, { tags: [] }]);
    expect(compare(contract, { tags: [1, "x", null] })).toEqual([]);
  });

  it("checks mixed-type arrays against the learned union", () => {
    const contract = learn([{ v: [1, "a"] }]);
    expect(compare(contract, { v: ["b", 2] })).toEqual([]);
    expect(compare(contract, { v: [true] })).toEqual([
      { kind: "type_changed", severity: "breaking", path: "$.v[*]", expected: "string | number", actual: "boolean" },
    ]);
  });

  it("does not cascade into children of a changed node", () => {
    const sample = { ...order, customer: "Asha" };
    expect(compare(orderContract, sample)).toEqual([
      { kind: "type_changed", severity: "breaking", path: "$.customer", expected: "object", actual: "string" },
    ]);
  });

  it("does not cascade into children of a node that became null", () => {
    const findings = compare(orderContract, { ...order, customer: null });
    expect(findings).toEqual([
      { kind: "became_nullable", severity: "breaking", path: "$.customer", expected: "object", actual: "null" },
    ]);
  });

  it("checks required fields relative to object observations when parent was sometimes null", () => {
    const contract = learn([{ user: { id: 1 } }, { user: null }]);
    expect(compare(contract, { user: {} })).toEqual([
      { kind: "field_missing", severity: "breaking", path: "$.user.id", expected: "number", actual: "missing" },
    ]);
  });

  it("quotes keys that aren't identifiers", () => {
    const contract = learn([{ "first name": "Asha" }]);
    expect(compare(contract, { "first name": 1 })[0]?.path).toBe('$["first name"]');
  });

  it("handles __proto__ and constructor keys safely", () => {
    const contract = learn([JSON.parse('{"__proto__": 1, "constructor": "x"}')]);
    expect(compare(contract, JSON.parse('{"__proto__": 2, "constructor": "y"}'))).toEqual([]);
    // "constructor" must be reported missing even though {} inherits a constructor
    expect(compare(contract, { __proto__: null } as unknown).map((f) => f.path).sort()).toEqual([
      "$.__proto__",
      "$.constructor",
    ]);
  });

  it("handles very deep bodies without overflowing the stack", () => {
    const deep = JSON.parse("[".repeat(100_000) + "]".repeat(100_000)) as unknown;
    const contract = learn([deep]);
    expect(compare(contract, deep)).toEqual([]);
  });
});

describe("compare: learned samples never drift (randomized, seeded)", () => {
  it("any sample used in learning produces zero findings", () => {
    for (let seed = 1; seed <= 300; seed++) {
      const rand = seededRandom(seed);
      const samples = Array.from({ length: 6 }, () => randomJson(rand));
      const contract = learn(samples);
      for (const sample of samples) {
        expect(compare(contract, sample, { reportNewFields: true }), `seed ${seed}`).toEqual([]);
      }
    }
  });
});
