import { describe, expect, it } from "vitest";
import { parseUsageBody, resolveEndpoint } from "../../src/api/usage.js";
import { compileRules } from "../../src/core/normalizePath.js";

describe("resolveEndpoint", () => {
  it("keeps full endpoint keys as they are", () => {
    expect(resolveEndpoint("GET /users/:id 200", [])).toBe("GET /users/:id 200");
    expect(resolveEndpoint("POST /orders 201", [])).toBe("POST /orders 201");
  });

  it("turns a URL into a GET 200 endpoint key, normalized like the proxy does", () => {
    expect(resolveEndpoint("/users/42", [])).toBe("GET /users/:id 200");
    expect(resolveEndpoint("/users/42?expand=1", [])).toBe("GET /users/:id 200");
    expect(resolveEndpoint("https://api.example.com/users/42", [])).toBe("GET /users/:id 200");
  });

  it("applies custom path rules", () => {
    const rules = compileRules([{ pattern: "[a-z]{2}-[A-Z]{2}", placeholder: ":locale" }]);
    expect(resolveEndpoint("/en-US/home", rules)).toBe("GET /:locale/home 200");
  });
});

describe("parseUsageBody", () => {
  it("accepts a valid body", () => {
    const body = { reports: [{ endpoint: "/users/1", paths: ["$.name", "$.address.city"] }] };
    expect(parseUsageBody(body)).toEqual(body.reports);
  });

  it("rejects malformed bodies with a message", () => {
    expect(parseUsageBody(null)).toEqual(expect.any(String));
    expect(parseUsageBody({ reports: "x" })).toEqual(expect.any(String));
    expect(parseUsageBody({ reports: [{ endpoint: 1, paths: [] }] })).toEqual(expect.any(String));
    expect(parseUsageBody({ reports: [{ endpoint: "/a", paths: ["name"] }] })).toMatch(/invalid path/);
  });

  it("rejects oversized bodies", () => {
    const tooManyReports = { reports: Array.from({ length: 101 }, () => ({ endpoint: "/a", paths: [] })) };
    expect(parseUsageBody(tooManyReports)).toMatch(/at most 100/);
    const tooManyPaths = { reports: [{ endpoint: "/a", paths: Array.from({ length: 1001 }, (_, i) => `$.f${i}`) }] };
    expect(parseUsageBody(tooManyPaths)).toMatch(/at most 1000/);
    const longPath = { reports: [{ endpoint: "/a", paths: ["$." + "x".repeat(600)] }] };
    expect(parseUsageBody(longPath)).toMatch(/invalid path/);
  });
});
