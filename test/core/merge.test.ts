import { describe, expect, it } from "vitest";
import { infer } from "../../src/core/infer.js";
import { emptyNode, merge } from "../../src/core/merge.js";
import { isNullable, isRequired, isUnion } from "../../src/core/schema.js";
import type { SchemaNode } from "../../src/core/types.js";
import { randomJson, seededRandom } from "../helpers/randomJson.js";

/** Learn a contract from samples the same way the proxy will. */
function learn(samples: unknown[]): SchemaNode {
  return samples.map((s) => infer(s)).reduce(merge, emptyNode());
}

describe("merge", () => {
  it("sums type counts and total count", () => {
    expect(merge(infer(1), infer(2))).toEqual({ types: { number: 2 }, count: 2 });
  });

  it("creates a union when types differ", () => {
    const node = merge(infer(1), infer("1"));
    expect(node.types).toEqual({ number: 1, string: 1 });
    expect(isUnion(node)).toBe(true);
  });

  it("null makes a node nullable but not a union", () => {
    const node = merge(infer(1), infer(null));
    expect(isNullable(node)).toBe(true);
    expect(isUnion(node)).toBe(false);
  });

  it("keeps keys present in every sample required", () => {
    const node = learn([{ id: 1, name: "a" }, { id: 2, name: "b" }]);
    expect(node.properties?.id?.presentCount).toBe(2);
    expect(isRequired(node, node.properties!.id!)).toBe(true);
  });

  it("makes keys missing in some samples optional", () => {
    const node = learn([{ id: 1, nickname: "x" }, { id: 2 }, { id: 3 }]);
    const nickname = node.properties!.nickname!;
    expect(nickname.presentCount).toBe(1);
    expect(isRequired(node, nickname)).toBe(false);
  });

  it("treats null and missing differently", () => {
    const node = learn([{ age: 28 }, { age: null }]);
    // age was always present (required) but sometimes null (nullable)
    expect(isRequired(node, node.properties!.age!)).toBe(true);
    expect(isNullable(node.properties!.age!.node)).toBe(true);
  });

  it("judges required-ness against object observations, not all observations", () => {
    // user is sometimes null; when it is an object, it always has an id
    const node = learn([{ user: { id: 1 } }, { user: null }, { user: { id: 2 } }]);
    const user = node.properties!.user!.node;
    expect(user.types).toEqual({ object: 2, null: 1 });
    expect(isRequired(user, user.properties!.id!)).toBe(true);
  });

  it("merges nested objects recursively", () => {
    const node = learn([{ user: { age: 1 } }, { user: { age: "1", city: "Pune" } }]);
    const user = node.properties!.user!.node;
    expect(user.properties!.age!.node.types).toEqual({ number: 1, string: 1 });
    expect(user.properties!.city!.presentCount).toBe(1);
  });

  it("does not let an empty array erase a learned item shape", () => {
    const node = learn([[{ id: 1 }], [], []]);
    expect(node.types).toEqual({ array: 3 });
    expect(node.items?.properties?.id?.presentCount).toBe(1);
  });

  it("learns item shape when the first arrays were empty", () => {
    const node = learn([[], [5]]);
    expect(node.items).toEqual({ types: { number: 1 }, count: 1 });
  });

  it("merges arrays of objects", () => {
    const node = learn([[{ id: 1 }], [{ id: 2, tag: "x" }, { id: 3 }]]);
    expect(node.items?.count).toBe(3);
    expect(node.items?.properties?.id?.presentCount).toBe(3);
    expect(node.items?.properties?.tag?.presentCount).toBe(1);
  });

  it("emptyNode is an identity", () => {
    const node = infer({ a: [1, { b: null }] });
    expect(merge(emptyNode(), node)).toEqual(node);
    expect(merge(node, emptyNode())).toEqual(node);
  });

  it("does not mutate its inputs", () => {
    const a = infer({ id: 1, tags: ["x"], user: { age: 1 } });
    const b = infer({ id: "1", tags: [], user: { age: null, city: "Pune" } });
    const aBefore = structuredClone(a);
    const bBefore = structuredClone(b);
    merge(a, b);
    expect(a).toEqual(aBefore);
    expect(b).toEqual(bBefore);
  });

  describe("properties (randomized, seeded)", () => {
    const RUNS = 300;

    it("is commutative: merge(a, b) equals merge(b, a)", () => {
      for (let seed = 1; seed <= RUNS; seed++) {
        const rand = seededRandom(seed);
        const a = infer(randomJson(rand));
        const b = infer(randomJson(rand));
        expect(merge(a, b), `seed ${seed}`).toEqual(merge(b, a));
      }
    });

    it("is associative: merge(merge(a, b), c) equals merge(a, merge(b, c))", () => {
      for (let seed = 1; seed <= RUNS; seed++) {
        const rand = seededRandom(seed);
        const [a, b, c] = [infer(randomJson(rand)), infer(randomJson(rand)), infer(randomJson(rand))];
        expect(merge(merge(a, b), c), `seed ${seed}`).toEqual(merge(a, merge(b, c)));
      }
    });

    it("count always equals the sum of type counts", () => {
      const check = (node: SchemaNode): void => {
        const sum = Object.values(node.types).reduce((s, n) => s + n, 0);
        expect(node.count).toBe(sum);
        for (const entry of Object.values(node.properties ?? {})) {
          // a key can't be present more often than its parent was an object
          expect(entry.presentCount).toBeLessThanOrEqual(node.types.object ?? 0);
          check(entry.node);
        }
        if (node.items) check(node.items);
      };
      for (let seed = 1; seed <= RUNS; seed++) {
        const rand = seededRandom(seed);
        check(learn(Array.from({ length: 5 }, () => randomJson(rand))));
      }
    });
  });
});
