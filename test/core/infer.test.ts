import { describe, expect, it } from "vitest";
import { infer } from "../../src/core/infer.js";
import { MAX_DEPTH } from "../../src/core/schema.js";

describe("infer", () => {
  it("records primitive types", () => {
    expect(infer("Asha")).toEqual({ types: { string: 1 }, count: 1 });
    expect(infer(true)).toEqual({ types: { boolean: 1 }, count: 1 });
    expect(infer(null)).toEqual({ types: { null: 1 }, count: 1 });
  });

  it("treats integers and floats both as number", () => {
    expect(infer(28)).toEqual({ types: { number: 1 }, count: 1 });
    expect(infer(28.5)).toEqual({ types: { number: 1 }, count: 1 });
  });

  it("infers a flat object with every key present once", () => {
    expect(infer({ id: 42, name: "Asha", age: 28 })).toEqual({
      types: { object: 1 },
      count: 1,
      properties: {
        id: { node: { types: { number: 1 }, count: 1 }, presentCount: 1 },
        name: { node: { types: { string: 1 }, count: 1 }, presentCount: 1 },
        age: { node: { types: { number: 1 }, count: 1 }, presentCount: 1 },
      },
    });
  });

  it("records null-valued fields as present with type null", () => {
    const node = infer({ age: null });
    expect(node.properties?.age).toEqual({ node: { types: { null: 1 }, count: 1 }, presentCount: 1 });
  });

  it("infers nested objects", () => {
    const node = infer({ user: { address: { city: "Pune" } } });
    const city = node.properties?.user?.node.properties?.address?.node.properties?.city;
    expect(city).toEqual({ node: { types: { string: 1 }, count: 1 }, presentCount: 1 });
  });

  it("merges all elements of an array of objects into one items node", () => {
    const node = infer([{ id: 1, name: "a" }, { id: 2 }]);
    expect(node.types).toEqual({ array: 1 });
    expect(node.items?.types).toEqual({ object: 2 });
    expect(node.items?.count).toBe(2);
    // name was in 1 of 2 elements, so it will be optional
    expect(node.items?.properties?.id?.presentCount).toBe(2);
    expect(node.items?.properties?.name?.presentCount).toBe(1);
  });

  it("builds a union for mixed-type arrays", () => {
    const node = infer([1, "two", null, 3]);
    expect(node.items).toEqual({ types: { number: 2, string: 1, null: 1 }, count: 4 });
  });

  it("gives empty arrays no items at all", () => {
    const node = infer([]);
    expect(node).toEqual({ types: { array: 1 }, count: 1 });
    expect(node.items).toBeUndefined();
  });

  it("handles nested arrays", () => {
    const node = infer([[1, 2], [3]]);
    expect(node.items?.types).toEqual({ array: 2 });
    expect(node.items?.items).toEqual({ types: { number: 3 }, count: 3 });
  });

  it("handles keys like __proto__ and constructor as normal data", () => {
    const sample = JSON.parse('{"__proto__": 1, "constructor": "x"}') as unknown;
    const node = infer(sample);
    expect(Object.keys(node.properties ?? {}).sort()).toEqual(["__proto__", "constructor"]);
    expect(node.properties?.["__proto__"]?.node.types).toEqual({ number: 1 });
    expect(node.properties?.["constructor"]?.node.types).toEqual({ string: 1 });
  });

  it("stops descending at MAX_DEPTH instead of overflowing the stack", () => {
    // 100,000 levels deep: plain recursion would throw RangeError.
    const deep = JSON.parse("[".repeat(100_000) + "]".repeat(100_000)) as unknown;
    const node = infer(deep);

    let current = node;
    let depth = 0;
    while (current.items) {
      current = current.items;
      depth++;
    }
    expect(depth).toBe(MAX_DEPTH);
    expect(current.types).toEqual({ array: 1 });
  });

  it("rejects values JSON can't contain", () => {
    expect(() => infer(undefined)).toThrow(TypeError);
    expect(() => infer(10n)).toThrow(TypeError);
  });
});
