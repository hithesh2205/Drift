import { describe, expect, it } from "vitest";
import { compileRules, endpointKey, normalizePath } from "../../src/core/normalizePath.js";

describe("normalizePath", () => {
  it("leaves static paths alone", () => {
    expect(normalizePath("/users")).toBe("/users");
    expect(normalizePath("/")).toBe("/");
    expect(normalizePath("")).toBe("/");
  });

  it("replaces numeric segments with :id", () => {
    expect(normalizePath("/users/42")).toBe("/users/:id");
    expect(normalizePath("/users/42/orders/7")).toBe("/users/:id/orders/:id");
  });

  it("replaces UUIDs with :uuid, case-insensitively", () => {
    expect(normalizePath("/orders/3f2504e0-4f89-11d3-9a0c-0305e82c3301")).toBe("/orders/:uuid");
    expect(normalizePath("/orders/3F2504E0-4F89-11D3-9A0C-0305E82C3301")).toBe("/orders/:uuid");
  });

  it("replaces long hex strings like Mongo ObjectIds with :id", () => {
    expect(normalizePath("/posts/507f1f77bcf86cd799439011")).toBe("/posts/:id");
  });

  it("keeps short hex-looking words", () => {
    expect(normalizePath("/cafe/beef")).toBe("/cafe/beef");
    expect(normalizePath("/v2/users")).toBe("/v2/users");
  });

  it("ignores query strings and fragments", () => {
    expect(normalizePath("/users/42?expand=true&x=1")).toBe("/users/:id");
    expect(normalizePath("/users#top")).toBe("/users");
  });

  it("ignores trailing and doubled slashes", () => {
    expect(normalizePath("/users/")).toBe("/users");
    expect(normalizePath("//users//42/")).toBe("/users/:id");
  });

  it("applies custom rules before built-in ones", () => {
    const rules = compileRules([
      { pattern: "[a-z]{2}-[A-Z]{2}", placeholder: ":locale" },
      { pattern: "\\d{4}", placeholder: ":year" },
    ]);
    expect(normalizePath("/en-US/reports/2024", rules)).toBe("/:locale/reports/:year");
    expect(normalizePath("/reports/42", rules)).toBe("/reports/:id");
  });

  it("requires custom rules to match the whole segment", () => {
    const rules = compileRules([{ pattern: "v\\d", placeholder: ":version" }]);
    expect(normalizePath("/v2/users", rules)).toBe("/:version/users");
    expect(normalizePath("/v2beta/users", rules)).toBe("/v2beta/users");
  });

  it("throws on an invalid custom regex", () => {
    expect(() => compileRules([{ pattern: "(", placeholder: ":x" }])).toThrow(SyntaxError);
  });
});

describe("endpointKey", () => {
  it("combines method, path and status", () => {
    expect(endpointKey("get", "/users/:id", 200)).toBe("GET /users/:id 200");
  });

  it("gives different status codes different keys", () => {
    expect(endpointKey("GET", "/users/:id", 200)).not.toBe(endpointKey("GET", "/users/:id", 404));
  });
});
