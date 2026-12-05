import http from "node:http";
import zlib from "node:zlib";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { AnalysisJob } from "../../src/analysis/analyze.js";
import { resolveConfig, type DriftConfig } from "../../src/config.js";
import type { ObserveResult } from "../../src/contracts/store.js";
import { createDrift, type Drift, type DriftDeps } from "../../src/drift.js";
import { silentLogger, type Logger } from "../../src/logger.js";
import { close, listen, rawRequest, unusedPort, type RequestInit } from "../helpers/http.js";

// ---------- a small backend with one route per tricky case ----------

const MAX_BODY = 4096;
let ageAsString = false; // flipped by tests to simulate drift

function userBody(id: number): string {
  return JSON.stringify({ id, name: `user${id}`, age: ageAsString ? String(20 + id) : 20 + id });
}

function backendHandler(req: http.IncomingMessage, res: http.ServerResponse): void {
  // Route on the path only, like a real backend would.
  const url = new URL(req.url ?? "/", "http://backend").pathname;

  const user = /^\/users\/(\d+)$/.exec(url);
  if (user) {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(userBody(Number(user[1])));
    return;
  }

  switch (url) {
    case "/chunked": {
      // no content-length: Node sends it with chunked transfer-encoding
      res.writeHead(200, { "Content-Type": "application/json" });
      res.write('{"items":[');
      res.write('{"id":1},');
      res.end('{"id":2}]}');
      return;
    }
    case "/gzip": {
      const body = zlib.gzipSync(JSON.stringify({ city: "Pune", pin: 411001 }));
      res.writeHead(200, { "Content-Type": "application/json", "Content-Encoding": "gzip", "Content-Length": body.length });
      res.end(body);
      return;
    }
    case "/big": {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ blob: "x".repeat(MAX_BODY * 2) }));
      return;
    }
    case "/image": {
      res.writeHead(200, { "Content-Type": "image/png" });
      res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0x10]));
      return;
    }
    case "/missing": {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "not found" }));
      return;
    }
    case "/headers": {
      res.writeHead(200, [
        ["Content-Type", "application/json"],
        ["Set-Cookie", "a=1; Path=/"],
        ["Set-Cookie", "b=2; Path=/"],
        ["X-Custom-Header", "Some Value"],
        ["Cache-Control", "no-store"],
      ]);
      res.end("{}");
      return;
    }
    case "/echo": {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        res.writeHead(201, { "Content-Type": req.headers["content-type"] ?? "application/octet-stream" });
        res.end(Buffer.concat(chunks));
      });
      return;
    }
    case "/break": {
      // headers and half a body, then the backend dies
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": 1000 });
      res.write('{"partial":');
      setTimeout(() => res.socket?.destroy(), 20);
      return;
    }
    default:
      res.writeHead(404);
      res.end();
  }
}

/** Headers that legitimately differ per connection or per send time. */
const CONNECTION_SPECIFIC = new Set(["date", "connection", "keep-alive"]);

function comparableHeaders(raw: string[]): [string, string][] {
  const pairs: [string, string][] = [];
  for (let i = 0; i < raw.length; i += 2) {
    if (!CONNECTION_SPECIFIC.has(raw[i]!.toLowerCase())) pairs.push([raw[i]!, raw[i + 1]!]);
  }
  return pairs;
}

// ---------- setup ----------

const backend = http.createServer(backendHandler);
let backendPort: number;
const servers: http.Server[] = [];

function configFor(target: string, overrides: Partial<DriftConfig> = {}): DriftConfig {
  return resolveConfig({ target, maxBodyBytes: MAX_BODY, learningSamples: 3, ...overrides });
}

async function startDrift(overrides: Partial<DriftConfig> = {}, deps: DriftDeps = {}): Promise<{ drift: Drift; port: number }> {
  const drift = createDrift(configFor(`http://127.0.0.1:${backendPort}`, overrides), { logger: silentLogger, ...deps });
  const { server, port } = await drift.start(0);
  servers.push(server);
  return { drift, port };
}

/** Wait until every response sent so far has been analyzed. */
async function settle(drift: Drift): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 20));
  await drift.queue.idle();
}

beforeAll(async () => {
  backendPort = await listen(backend);
});

afterEach(async () => {
  ageAsString = false;
  await Promise.all(servers.splice(0).map(close));
});

afterAll(async () => {
  await close(backend);
});

// ---------- tests ----------

describe("proxy: responses are byte-identical with and without Drift", () => {
  // `status` guards against the test passing vacuously (e.g. both sides returning 404).
  const cases: { name: string; path: string; status: number; init?: RequestInit }[] = [
    { name: "plain JSON", path: "/users/1", status: 200 },
    { name: "JSON with a query string", path: "/users/1?expand=true", status: 200 },
    { name: "chunked JSON", path: "/chunked", status: 200 },
    { name: "gzipped JSON (client gets the compressed bytes)", path: "/gzip", status: 200, init: { headers: { "accept-encoding": "gzip" } } },
    { name: "JSON over the analysis size cap", path: "/big", status: 200 },
    { name: "binary non-JSON", path: "/image", status: 200 },
    { name: "404 JSON", path: "/missing", status: 404 },
    { name: "repeated and custom headers", path: "/headers", status: 200 },
    { name: "unknown route", path: "/nope", status: 404 },
    { name: "HEAD request", path: "/users/1", status: 200, init: { method: "HEAD" } },
    {
      name: "POST body forwarded untouched",
      path: "/echo",
      status: 201,
      init: { method: "POST", headers: { "content-type": "application/json" }, body: Buffer.from('{"hello":"wörld","n":[1,2,3]}') },
    },
  ];

  for (const { name, path, status, init } of cases) {
    it(name, async () => {
      const { port } = await startDrift();
      const direct = await rawRequest(backendPort, path, init);
      const proxied = await rawRequest(port, path, init);

      expect(direct.status).toBe(status);
      expect(proxied.status).toBe(direct.status);
      expect(proxied.statusMessage).toBe(direct.statusMessage);
      expect(comparableHeaders(proxied.rawHeaders)).toEqual(comparableHeaders(direct.rawHeaders));
      expect(proxied.body.equals(direct.body)).toBe(true);
    });
  }
});

describe("proxy: what gets analyzed", () => {
  it("learns a contract from JSON responses, keyed by normalized path", async () => {
    const { drift, port } = await startDrift();
    for (const id of [1, 2, 3]) await rawRequest(port, `/users/${id}?x=${id}`);
    await settle(drift);

    expect(drift.store.list().map((c) => c.endpointKey)).toEqual(["GET /users/:id 200"]);
    const contract = drift.store.get("GET /users/:id 200");
    expect(contract).toMatchObject({ state: "stable", sampleCount: 3 });
    expect(Object.keys(contract?.schema.properties ?? {}).sort()).toEqual(["age", "id", "name"]);
  });

  it("detects drift once the contract is stable", async () => {
    const results: ObserveResult[] = [];
    const { drift, port } = await startDrift({}, { onResult: (_key, r) => void results.push(r) });
    for (const id of [1, 2, 3]) await rawRequest(port, `/users/${id}`);
    await settle(drift);

    ageAsString = true;
    const res = await rawRequest(port, "/users/4");
    expect(JSON.parse(res.body.toString())).toMatchObject({ age: "24" }); // client unaffected
    await settle(drift);

    const last = results.at(-1);
    expect(last?.status).toBe("compared");
    expect(last?.status === "compared" && last.findings).toEqual([
      { kind: "type_changed", severity: "breaking", path: "$.age", expected: "number", actual: "string" },
    ]);
  });

  it("decodes gzip for analysis only", async () => {
    const { drift, port } = await startDrift({ learningSamples: 1 });
    await rawRequest(port, "/gzip", { headers: { "accept-encoding": "gzip" } });
    await settle(drift);
    expect(Object.keys(drift.store.get("GET /gzip 200")?.schema.properties ?? {}).sort()).toEqual(["city", "pin"]);
  });

  it("analyzes chunked responses as one body", async () => {
    const { drift, port } = await startDrift({ learningSamples: 1 });
    await rawRequest(port, "/chunked");
    await settle(drift);
    expect(drift.store.get("GET /chunked 200")?.schema.properties?.items?.node.items?.types).toEqual({ object: 2 });
  });

  it("skips bodies over the size cap, non-JSON, and non-2xx", async () => {
    const analyze = vi.fn();
    const { drift, port } = await startDrift({}, { analyze });
    await rawRequest(port, "/big");
    await rawRequest(port, "/image");
    await rawRequest(port, "/missing");
    await settle(drift);
    expect(analyze).not.toHaveBeenCalled();
  });

  it("analyzes only 1 in N responses with sampleRate", async () => {
    const analyze = vi.fn<(job: AnalysisJob) => void>();
    const { drift, port } = await startDrift({ sampleRate: 2 }, { analyze });
    for (const id of [1, 2, 3, 4]) await rawRequest(port, `/users/${id}`);
    await settle(drift);
    expect(analyze).toHaveBeenCalledTimes(2);
    expect(analyze.mock.calls.map(([job]) => job.url)).toEqual(["/users/2", "/users/4"]);
  });
});

describe("proxy: analysis can never hurt the client", () => {
  it("a throwing analyzer does not change responses", async () => {
    const logger: Logger = { ...silentLogger, error: vi.fn() };
    const { drift, port } = await startDrift({}, {
      logger,
      analyze: () => {
        throw new Error("injected analysis failure");
      },
    });

    for (const id of [1, 2, 3]) {
      const direct = await rawRequest(backendPort, `/users/${id}`);
      const proxied = await rawRequest(port, `/users/${id}`);
      expect(proxied.status).toBe(200);
      expect(proxied.body.equals(direct.body)).toBe(true);
    }
    await settle(drift);
    expect(logger.error).toHaveBeenCalledTimes(3);
  });

  it("a rejecting async analyzer does not change responses", async () => {
    const { drift, port } = await startDrift({}, { analyze: async () => Promise.reject(new Error("async failure")) });
    const res = await rawRequest(port, "/users/1");
    expect(res.status).toBe(200);
    await settle(drift);
    expect((await rawRequest(port, "/users/2")).status).toBe(200);
  });

  it("a stuck analyzer does not block later responses", async () => {
    // never resolves: the queue stays busy forever
    const { port } = await startDrift({}, { analyze: () => new Promise(() => {}) });
    for (const id of [1, 2, 3, 4, 5]) {
      expect((await rawRequest(port, `/users/${id}`)).status).toBe(200);
    }
  });
});

describe("proxy: backend connections", () => {
  it("reuses connections to the backend instead of opening one per request", async () => {
    let opened = 0;
    const countConnection = () => opened++;
    backend.on("connection", countConnection);
    try {
      const { port } = await startDrift();
      for (let i = 0; i < 10; i++) expect((await rawRequest(port, "/users/1")).status).toBe(200);
      expect(opened).toBe(1); // one pooled keep-alive connection for 10 sequential requests
    } finally {
      backend.off("connection", countConnection);
    }
  });
});

describe("proxy: backend failures", () => {
  it("returns 502 when the backend is down", async () => {
    const deadPort = await unusedPort();

    const drift = createDrift(configFor(`http://127.0.0.1:${deadPort}`), { logger: silentLogger });
    const { server, port } = await drift.start(0);
    servers.push(server);

    const res = await rawRequest(port, "/users/1");
    expect(res.status).toBe(502);
    expect(JSON.parse(res.body.toString())).toMatchObject({ error: "Bad Gateway" });

    // Drift is still up
    expect((await rawRequest(port, "/__drift/health")).status).toBe(200);
  });

  it("aborts the client response if the backend dies mid-body, and keeps running", async () => {
    const analyze = vi.fn();
    const { drift, port } = await startDrift({}, { analyze });
    await expect(rawRequest(port, "/break")).rejects.toThrow();
    await settle(drift);
    expect(analyze).not.toHaveBeenCalled(); // a truncated body is never analyzed
    expect((await rawRequest(port, "/users/1")).status).toBe(200);
  });
});

describe("health endpoint", () => {
  it("reports status without touching the backend", async () => {
    const { drift, port } = await startDrift({ learningSamples: 1 });
    await rawRequest(port, "/users/1");
    await settle(drift);
    const res = await rawRequest(port, "/__drift/health");
    expect(JSON.parse(res.body.toString())).toEqual({ status: "ok", database: "disabled", contracts: 1, queuedJobs: 0, droppedJobs: 0 });
  });
});
