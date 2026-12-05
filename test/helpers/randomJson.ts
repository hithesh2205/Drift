/**
 * Tiny seeded random JSON generator for property-style tests.
 * Seeded so a failing case can be reproduced exactly from its seed.
 */

/** mulberry32: a small, fast, well-known 32-bit PRNG. Returns floats in [0, 1). */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// A small key pool so different samples share keys (otherwise merges never overlap).
const KEYS = ["id", "name", "age", "tags", "user", "items", "meta", "first name", "__proto__", "constructor"];

export function randomJson(rand: () => number, maxDepth = 4): unknown {
  const pick = <T>(list: readonly T[]): T => list[Math.floor(rand() * list.length)]!;
  const leafOnly = maxDepth <= 0;
  const kind = pick(leafOnly ? ["string", "number", "boolean", "null"] : ["string", "number", "boolean", "null", "object", "array", "object", "array"]);

  switch (kind) {
    case "string":
      return pick(["", "a", "Asha", "42"]);
    case "number":
      return pick([0, 1, -3, 2.5, 28]);
    case "boolean":
      return rand() < 0.5;
    case "null":
      return null;
    case "array": {
      const length = Math.floor(rand() * 4); // includes empty arrays
      return Array.from({ length }, () => randomJson(rand, maxDepth - 1));
    }
    default: {
      // Built through JSON.parse so keys like "__proto__" become real own
      // properties, exactly as they would in a real response body.
      const entries: string[] = [];
      for (const key of KEYS) {
        if (rand() < 0.4) entries.push(`${JSON.stringify(key)}:${JSON.stringify(randomJson(rand, maxDepth - 1))}`);
      }
      return JSON.parse(`{${entries.join(",")}}`);
    }
  }
}
