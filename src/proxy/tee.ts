/**
 * Collects a copy of a response body while it streams to the client.
 * The client stream is never touched here: this only receives the same chunks.
 */
export class BodyTee {
  private chunks: Buffer[] = [];
  private size = 0;
  /** True once the body passed maxBytes. The copy is then discarded. */
  overflowed = false;

  constructor(private readonly maxBytes: number) {}

  push(chunk: Buffer): void {
    if (this.overflowed) return;
    this.size += chunk.length;
    if (this.size > this.maxBytes) {
      // Too big to analyze: stop collecting and free what we held right away.
      this.overflowed = true;
      this.chunks = [];
      return;
    }
    this.chunks.push(chunk);
  }

  /** The full copied body, or null if it exceeded the cap. */
  body(): Buffer | null {
    return this.overflowed ? null : Buffer.concat(this.chunks, this.size);
  }
}

/** Only successful JSON responses are worth copying; everything else streams through untouched. */
export function shouldCollect(statusCode: number, contentType: string | undefined): boolean {
  const ok = statusCode >= 200 && statusCode < 300;
  return ok && (contentType ?? "").toLowerCase().includes("application/json");
}

/**
 * Hop-by-hop headers describe one connection (client<->Drift or Drift<->backend),
 * not the message, so a proxy must not forward them (RFC 9110 section 7.6.1).
 * Node sets its own framing (chunked or content-length) on the client side.
 */
const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

/**
 * Filter a flat rawHeaders list ([name, value, name, value, ...]).
 * Working on rawHeaders keeps the original header casing and repeated headers
 * like multiple Set-Cookie lines exactly as the backend sent them.
 */
export function stripHopByHop(rawHeaders: readonly string[]): string[] {
  // The Connection header can name extra headers that are hop-by-hop for this message.
  const extra = new Set<string>();
  for (let i = 0; i < rawHeaders.length; i += 2) {
    if (rawHeaders[i]!.toLowerCase() === "connection") {
      for (const name of rawHeaders[i + 1]!.split(",")) extra.add(name.trim().toLowerCase());
    }
  }

  const result: string[] = [];
  for (let i = 0; i < rawHeaders.length; i += 2) {
    const name = rawHeaders[i]!;
    const lower = name.toLowerCase();
    if (HOP_BY_HOP.has(lower) || extra.has(lower)) continue;
    result.push(name, rawHeaders[i + 1]!);
  }
  return result;
}
