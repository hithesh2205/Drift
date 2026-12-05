import { describe, expect, it } from "vitest";
import { UsageStore } from "../../src/contracts/usage.js";

const KEY = "GET /users/:id 200";

describe("UsageStore", () => {
  it("returns only paths it didn't know yet", () => {
    const usage = new UsageStore();
    expect(usage.add(KEY, ["$.name", "$.age"])).toEqual(["$.name", "$.age"]);
    expect(usage.add(KEY, ["$.age", "$.email"])).toEqual(["$.email"]);
    expect(usage.pathsFor(KEY)).toEqual(["$.age", "$.email", "$.name"]);
  });

  it("answers isUsed per endpoint", () => {
    const usage = new UsageStore();
    usage.add(KEY, ["$.address.city"]);
    expect(usage.isUsed(KEY, "$.address")).toBe(true);
    expect(usage.isUsed(KEY, "$.email")).toBe(false);
    expect(usage.isUsed("GET /other 200", "$.address")).toBe(false);
  });

  it("caps how many paths one endpoint can hold", () => {
    const usage = new UsageStore(3);
    expect(usage.add(KEY, ["$.a", "$.b", "$.c", "$.d"])).toEqual(["$.a", "$.b", "$.c"]);
    expect(usage.pathsFor(KEY)).toHaveLength(3);
  });
});
