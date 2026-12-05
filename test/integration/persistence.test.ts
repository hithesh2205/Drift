import http from "node:http";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { resolveConfig, type DriftConfig } from "../../src/config.js";
import type { ObserveResult } from "../../src/contracts/store.js";
import { createDrift, type Drift, type DriftDeps } from "../../src/drift.js";
import { silentLogger, type Logger } from "../../src/logger.js";
import { close, getJson, listen, postJson, rawRequest, unusedPort } from "../helpers/http.js";
import { TestMongo } from "../helpers/mongo.js";

/**
 * Phase 3 acceptance tests:
 *  - restarting Drift keeps stable contracts
 *  - repeated drift gives one event with a growing count
 *  - the proxy keeps working with MongoDB stopped
 */

// A backend whose "age" field can be switched to a string.
let ageAsString = false;
const backend = http.createServer((req, res) => {
  const id = Number(/\/users\/(\d+)/.exec(req.url ?? "")?.[1] ?? 0);
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ id, name: `user${id}`, age: ageAsString ? String(id) : id }));
});
let backendPort: number;

const mongo = new TestMongo();
const running: Drift[] = [];

beforeAll(async () => {
  backendPort = await listen(backend);
  await mongo.start();
});

afterEach(async () => {
  ageAsString = false;
  await Promise.all(running.splice(0).map((drift) => drift.stop()));
});

afterAll(async () => {
  await close(backend);
  await mongo.stop();
});

const USERS = "GET /users/:id 200";

async function startDrift(overrides: Partial<DriftConfig> = {}, deps: DriftDeps = {}) {
  const config = resolveConfig({ target: `http://127.0.0.1:${backendPort}`, learningSamples: 3, ...overrides });
  const drift = createDrift(config, { logger: silentLogger, ...deps });
  const { port } = await drift.start(0);
  running.push(drift);
  return { drift, port };
}

async function sendUsers(port: number, ids: number[]): Promise<void> {
  for (const id of ids) expect((await rawRequest(port, `/users/${id}`)).status).toBe(200);
}

/** Wait for analysis of everything sent so far, then write buffered data. */
async function settle(drift: Drift): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 20));
  await drift.queue.idle();
  await drift.persistence.flush();
}

describe("persistence", () => {
  it("keeps stable contracts across a restart", async () => {
    const uri = mongo.freshUri();

    const first = await startDrift({ mongoUri: uri });
    await sendUsers(first.port, [1, 2, 3]);
    await settle(first.drift);
    expect(first.drift.store.get(USERS)?.state).toBe("stable");
    await first.drift.stop();
    running.splice(running.indexOf(first.drift), 1);

    // A brand-new Drift process on the same database
    const results: ObserveResult[] = [];
    const second = await startDrift({ mongoUri: uri }, { onResult: (_key, r) => void results.push(r) });
    expect(second.drift.store.get(USERS)).toMatchObject({ state: "stable", sampleCount: 3 });

    // It compares straight away, without learning again
    ageAsString = true;
    await sendUsers(second.port, [4]);
    await settle(second.drift);
    expect(results).toHaveLength(1);
    expect(results[0]?.status === "compared" && results[0].findings.map((f) => f.path)).toEqual(["$.age"]);
  });

  it("turns repeated drift into one event with a growing count, and counts affected responses", async () => {
    const { drift, port } = await startDrift({ mongoUri: mongo.freshUri() });
    const { DriftEvent, EndpointStat } = drift.database!.models;

    await sendUsers(port, [1, 2, 3]); // learning
    await sendUsers(port, [4, 5]); // fine
    ageAsString = true;
    await sendUsers(port, [6, 7, 8, 9, 10]); // drifted
    await settle(drift);

    const events = await DriftEvent.find().lean();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ endpointKey: USERS, kind: "type_changed", path: "$.age", occurrenceCount: 5, resolved: false });

    const stats = await EndpointStat.findOne({ endpointKey: USERS }).lean();
    expect(stats).toMatchObject({ totalResponses: 7, affectedResponses: 5 });
  });

  it("resolve marks an event resolved; relearn resets the contract and is saved", async () => {
    const { drift, port } = await startDrift({ mongoUri: mongo.freshUri() });
    await sendUsers(port, [1, 2, 3]);
    ageAsString = true;
    await sendUsers(port, [4]);
    await settle(drift);

    const event = await drift.database!.models.DriftEvent.findOne().lean();
    const resolved = await postJson(port, `/__drift/api/events/${event!.fingerprint}/resolve`);
    expect(resolved).toEqual({ status: 200, body: { fingerprint: event!.fingerprint, resolved: true } });
    expect((await drift.database!.models.DriftEvent.findOne().lean())?.resolved).toBe(true);

    // The backend change was intentional: relearn the endpoint
    const relearned = await postJson(port, `/__drift/api/contracts/${encodeURIComponent(USERS)}/relearn`);
    expect(relearned).toEqual({ status: 200, body: { endpointKey: USERS, state: "learning" } });
    await settle(drift);
    expect(await drift.database!.models.Contract.findOne({ endpointKey: USERS }).lean()).toMatchObject({ state: "learning", sampleCount: 0 });

    // The new shape is learned as normal and stops being drift
    await sendUsers(port, [5, 6, 7, 8]);
    await settle(drift);
    expect(drift.store.get(USERS)?.state).toBe("stable");
    expect((await drift.database!.models.DriftEvent.findOne().lean())?.occurrenceCount).toBe(1);
  });

  it("returns 404 for unknown contracts and events", async () => {
    const { port } = await startDrift({ mongoUri: mongo.freshUri() });
    expect((await postJson(port, `/__drift/api/contracts/${encodeURIComponent("GET /nope 200")}/relearn`)).status).toBe(404);
    expect((await postJson(port, "/__drift/api/events/abc/resolve")).status).toBe(404);
  });
});

describe("without MongoDB", () => {
  it("keeps proxying and analyzing in memory when MongoDB is unreachable", async () => {
    const logger: Logger = { ...silentLogger, warn: vi.fn() };
    const results: ObserveResult[] = [];
    const { drift, port } = await startDrift(
      { mongoUri: `mongodb://127.0.0.1:${await unusedPort()}/drift` },
      { logger, onResult: (_key, r) => void results.push(r) },
    );

    await sendUsers(port, [1, 2, 3]);
    ageAsString = true;
    await sendUsers(port, [4]);
    await settle(drift);

    expect(drift.store.get(USERS)?.state).toBe("stable");
    expect(results.at(-1)?.status === "compared" && results.at(-1)).toMatchObject({ findings: [{ path: "$.age" }] });
    expect(await getJson(port, "/__drift/health")).toMatchObject({ status: "ok", database: "disconnected" });
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("MongoDB unavailable"));

    // Event endpoints say plainly that they need the database
    expect((await postJson(port, "/__drift/api/events/abc/resolve")).status).toBe(503);
  });

  it("keeps proxying when MongoDB goes away while Drift is running", async () => {
    const ownMongo = new TestMongo();
    await ownMongo.start();
    const { drift, port } = await startDrift({ mongoUri: ownMongo.freshUri() });
    expect(drift.database?.isConnected).toBe(true);

    await ownMongo.stop();
    const started = Date.now();
    await sendUsers(port, [1, 2, 3, 4, 5]);
    // Requests are not slowed down by the dead database
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("works with no mongoUri at all (memory only)", async () => {
    const { drift, port } = await startDrift();
    await sendUsers(port, [1, 2, 3]);
    await settle(drift);
    expect(drift.store.get(USERS)?.state).toBe("stable");
    expect(await getJson(port, "/__drift/health")).toMatchObject({ database: "disabled" });
  });
});
