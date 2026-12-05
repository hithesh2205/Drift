import { describe, expect, it } from "vitest";
import { describeSchema } from "../../src/core/describe.js";
import { infer } from "../../src/core/infer.js";
import { emptyNode, merge } from "../../src/core/merge.js";

function learn(samples: unknown[]) {
  return samples.map((s) => infer(s)).reduce(merge, emptyNode());
}

describe("describeSchema", () => {
  it("renders primitives, unions and null", () => {
    expect(describeSchema(learn([1]))).toBe("number");
    expect(describeSchema(learn([1, "a"]))).toBe("string | number");
    expect(describeSchema(learn([1, null]))).toBe("number | null");
    expect(describeSchema(emptyNode())).toBe("unknown");
  });

  it("renders objects with optional and nullable fields", () => {
    const schema = learn([
      { id: 1, nickname: "a", age: 20 },
      { id: 2, age: null },
    ]);
    expect(describeSchema(schema)).toBe(["{", "  id: number", "  nickname?: string", "  age: number | null", "}"].join("\n"));
  });

  it("renders nested objects with indentation", () => {
    const schema = learn([{ user: { address: { city: "Pune" } } }]);
    expect(describeSchema(schema)).toBe(
      ["{", "  user: {", "    address: {", "      city: string", "    }", "  }", "}"].join("\n"),
    );
  });

  it("renders arrays, union arrays and arrays never seen with elements", () => {
    expect(describeSchema(learn([["a"]]))).toBe("string[]");
    expect(describeSchema(learn([[1, "a"]]))).toBe("(string | number)[]");
    expect(describeSchema(learn([[]]))).toBe("unknown[]");
    expect(describeSchema(learn([[{ id: 1 }]]))).toBe(["{", "  id: number", "}[]"].join("\n"));
  });

  it("quotes keys that are not identifiers", () => {
    expect(describeSchema(learn([{ "first name": "x" }]))).toBe(['{', '  "first name": string', '}'].join("\n"));
  });

  it("renders empty objects", () => {
    expect(describeSchema(learn([{}]))).toBe("{}");
  });
});
