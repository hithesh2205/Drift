import { promisify } from "node:util";
import zlib from "node:zlib";

const gunzip = promisify(zlib.gunzip);
const inflate = promisify(zlib.inflate);
const inflateRaw = promisify(zlib.inflateRaw);
const brotliDecompress = promisify(zlib.brotliDecompress);

/** Thrown for encodings we don't decode (e.g. zstd, or stacked encodings). */
export class UnsupportedEncodingError extends Error {}

function isTooLarge(err: unknown): boolean {
  return (err as NodeJS.ErrnoException | undefined)?.code === "ERR_BUFFER_TOO_LARGE";
}

/**
 * Decompress the analysis copy of a body. The client already received the
 * original compressed bytes; this only affects what we analyze.
 *
 * Uses the async zlib API so decompression runs on libuv's thread pool instead
 * of blocking the event loop that is also serving proxied traffic.
 *
 * maxOutputLength guards against "zip bombs": a 1 MB gzip body can expand to
 * gigabytes. Returns null if the decoded body would exceed maxBytes.
 */
export async function decodeBody(body: Buffer, encoding: string | undefined, maxBytes: number): Promise<Buffer | null> {
  const enc = (encoding ?? "identity").trim().toLowerCase();
  const opts = { maxOutputLength: maxBytes };
  try {
    switch (enc) {
      case "":
      case "identity":
        return body;
      case "gzip":
      case "x-gzip":
        return await gunzip(body, opts);
      case "br":
        return await brotliDecompress(body, opts);
      case "deflate":
        // HTTP "deflate" should be zlib-wrapped, but some servers send raw deflate.
        try {
          return await inflate(body, opts);
        } catch (err) {
          if (isTooLarge(err)) throw err;
          return await inflateRaw(body, opts);
        }
      default:
        throw new UnsupportedEncodingError(`unsupported content-encoding "${encoding}"`);
    }
  } catch (err) {
    if (isTooLarge(err)) return null;
    throw err;
  }
}
