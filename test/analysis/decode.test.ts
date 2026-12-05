import zlib from "node:zlib";
import { describe, expect, it } from "vitest";
import { decodeBody, UnsupportedEncodingError } from "../../src/analysis/decode.js";

const json = Buffer.from(JSON.stringify({ id: 1, name: "Asha", tags: ["a", "b"] }));
const MAX = 1024 * 1024;

describe("decodeBody", () => {
  it("passes identity / missing encodings through", async () => {
    expect(await decodeBody(json, undefined, MAX)).toEqual(json);
    expect(await decodeBody(json, "identity", MAX)).toEqual(json);
  });

  it("decodes gzip, br and deflate", async () => {
    expect(await decodeBody(zlib.gzipSync(json), "gzip", MAX)).toEqual(json);
    expect(await decodeBody(zlib.gzipSync(json), "x-gzip", MAX)).toEqual(json);
    expect(await decodeBody(zlib.brotliCompressSync(json), "br", MAX)).toEqual(json);
    expect(await decodeBody(zlib.deflateSync(json), "deflate", MAX)).toEqual(json);
  });

  it("accepts raw deflate, which some servers send by mistake", async () => {
    expect(await decodeBody(zlib.deflateRawSync(json), "deflate", MAX)).toEqual(json);
  });

  it("is case-insensitive", async () => {
    expect(await decodeBody(zlib.gzipSync(json), "GZIP", MAX)).toEqual(json);
  });

  it("returns null when the decoded body is over the limit (zip-bomb guard)", async () => {
    // 10 MB of zeros compresses to about 10 KB
    const bomb = zlib.gzipSync(Buffer.alloc(10 * 1024 * 1024));
    expect(bomb.length).toBeLessThan(MAX);
    expect(await decodeBody(bomb, "gzip", MAX)).toBeNull();
  });

  it("throws on unsupported encodings", async () => {
    await expect(decodeBody(json, "zstd", MAX)).rejects.toBeInstanceOf(UnsupportedEncodingError);
  });

  it("throws on corrupt data", async () => {
    await expect(decodeBody(Buffer.from("not gzip"), "gzip", MAX)).rejects.toThrow();
  });
});
