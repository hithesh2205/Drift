import { describe, expect, it } from "vitest";
import { BodyTee, shouldCollect, stripHopByHop } from "../../src/proxy/tee.js";

describe("BodyTee", () => {
  it("collects chunks into one buffer", () => {
    const tee = new BodyTee(100);
    tee.push(Buffer.from('{"a":'));
    tee.push(Buffer.from("1}"));
    expect(tee.body()?.toString()).toBe('{"a":1}');
  });

  it("accepts a body exactly at the cap", () => {
    const tee = new BodyTee(4);
    tee.push(Buffer.from("abcd"));
    expect(tee.body()?.toString()).toBe("abcd");
  });

  it("gives up once the body exceeds the cap", () => {
    const tee = new BodyTee(4);
    tee.push(Buffer.from("abc"));
    tee.push(Buffer.from("de"));
    tee.push(Buffer.from("f"));
    expect(tee.overflowed).toBe(true);
    expect(tee.body()).toBeNull();
  });
});

describe("shouldCollect", () => {
  it("collects 2xx JSON", () => {
    expect(shouldCollect(200, "application/json")).toBe(true);
    expect(shouldCollect(201, "application/json; charset=utf-8")).toBe(true);
    expect(shouldCollect(200, "Application/JSON")).toBe(true);
  });

  it("skips non-2xx", () => {
    expect(shouldCollect(404, "application/json")).toBe(false);
    expect(shouldCollect(500, "application/json")).toBe(false);
    expect(shouldCollect(304, "application/json")).toBe(false);
  });

  it("skips non-JSON or missing content types", () => {
    expect(shouldCollect(200, "text/html")).toBe(false);
    expect(shouldCollect(200, "image/png")).toBe(false);
    expect(shouldCollect(200, undefined)).toBe(false);
  });
});

describe("stripHopByHop", () => {
  it("removes hop-by-hop headers and keeps the rest with original casing", () => {
    const raw = ["Content-Type", "application/json", "Connection", "keep-alive", "Keep-Alive", "timeout=5", "Transfer-Encoding", "chunked", "X-Request-Id", "abc"];
    expect(stripHopByHop(raw)).toEqual(["Content-Type", "application/json", "X-Request-Id", "abc"]);
  });

  it("keeps repeated headers like Set-Cookie", () => {
    const raw = ["Set-Cookie", "a=1", "Set-Cookie", "b=2"];
    expect(stripHopByHop(raw)).toEqual(raw);
  });

  it("removes headers listed in the Connection header", () => {
    const raw = ["Connection", "close, X-Internal", "X-Internal", "secret", "X-Public", "ok"];
    expect(stripHopByHop(raw)).toEqual(["X-Public", "ok"]);
  });
});
