import http from "node:http";
import type { AddressInfo } from "node:net";

/** Shared HTTP helpers for the integration tests. */

export interface RawResponse {
  status: number;
  statusMessage: string;
  rawHeaders: string[];
  body: Buffer;
}

export interface RequestInit {
  method?: string;
  headers?: http.OutgoingHttpHeaders;
  body?: Buffer;
}

/**
 * A plain HTTP request with no decompression and no header normalization,
 * so we can compare exactly what was sent over the wire.
 */
export function rawRequest(port: number, path: string, init: RequestInit = {}): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const options = { port, host: "127.0.0.1", path, method: init.method ?? "GET", headers: init.headers, agent: false };
    const req = http.request(options, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () =>
        resolve({
          status: res.statusCode ?? 0,
          statusMessage: res.statusMessage ?? "",
          rawHeaders: res.rawHeaders,
          body: Buffer.concat(chunks),
        }),
      );
      res.on("error", reject);
      res.on("aborted", () => reject(new Error("response aborted")));
    });
    req.on("error", reject);
    req.end(init.body);
  });
}

export async function getJson(port: number, path: string): Promise<unknown> {
  return JSON.parse((await rawRequest(port, path)).body.toString());
}

export async function postJson(port: number, path: string): Promise<{ status: number; body: unknown }> {
  const res = await rawRequest(port, path, { method: "POST" });
  return { status: res.status, body: JSON.parse(res.body.toString()) };
}

/** Listen on a random free port. */
export function listen(server: http.Server): Promise<number> {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)));
}

export function close(server: http.Server): Promise<void> {
  return new Promise((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });
}

/** A port nothing is listening on (it was free a moment ago). */
export async function unusedPort(): Promise<number> {
  const server = http.createServer();
  const port = await listen(server);
  await close(server);
  return port;
}
