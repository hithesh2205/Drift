import { describe, expect, it } from "vitest";
import { isPathUsed } from "../../src/core/usage.js";

describe("isPathUsed", () => {
  const used = new Set(["$.name", "$.user.age", "$.items[*].price", '$["first name"]']);

  it("matches the exact path", () => {
    expect(isPathUsed("$.name", used)).toBe(true);
    expect(isPathUsed("$.user.age", used)).toBe(true);
  });

  it("matches when the UI reads something inside the drifted path", () => {
    expect(isPathUsed("$.user", used)).toBe(true); // $.user.age is read
    expect(isPathUsed("$.items", used)).toBe(true); // $.items[*].price is read
    expect(isPathUsed("$.items[*]", used)).toBe(true);
    expect(isPathUsed("$", used)).toBe(true);
  });

  it("does not match unread fields", () => {
    expect(isPathUsed("$.email", used)).toBe(false);
    expect(isPathUsed("$.user.email", used)).toBe(false);
    expect(isPathUsed("$.user.age.extra", used)).toBe(false); // deeper than what was read
  });

  it("does not treat a longer key name as a child", () => {
    expect(isPathUsed("$.na", used)).toBe(false); // "$.name" starts with "$.na" but is a different key
    expect(isPathUsed("$.user.a", used)).toBe(false);
  });

  it("works with quoted keys", () => {
    expect(isPathUsed('$["first name"]', used)).toBe(true);
  });

  it("is false when nothing has been read", () => {
    expect(isPathUsed("$.name", new Set())).toBe(false);
  });
});
