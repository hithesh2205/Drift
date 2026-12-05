import http from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMockBackend } from "../../mock-backend/server.js";
import { resolveConfig } from "../../src/config.js";
import { createDrift, type Drift } from "../../src/drift.js";
import { silentLogger } from "../../src/logger.js";
import { close, getJson, listen, postJson, rawRequest } from "../helpers/http.js";
import { TestMongo } from "../helpers/mongo.js";
import { TestSocket } from "../helpers/ws.js";

/**
 * Phase 4 acceptance test: the demo flow from the spec, end to end.
 * traffic while learning -> contract becomes stable -> /__mutate -> live alert within a second
 */

const mongo = new TestMongo();
const backend = http.createServer(createMockBackend());
let backendPort: number;
let drift: Drift;
let port: number;
let socket: TestSocket;

// A fake built dashboard, so we can test that Drift serves it.
const dashboardDir = mkdtempSync(join(tmpdir(), "drift-dashboard-"));
writeFileSync(join(dashboardDir, "index.html"), "<!doctype html><title>Drift</title>");

const USER = "GET /users/:id 200";

beforeAll(async () => {
  await mongo.start();
  backendPort = await listen(backend);
  drift = createDrift(
    resolveConfig({
      target: `http://127.0.0.1:${backendPort}`,
      learningSamples: 10,
      reportNewFields: true,
      mongoUri: mongo.freshUri(),
      dashboardDir,
    }),
    { logger: silentLogger },
  );
  ({ port } = await drift.start(0));
  socket = await TestSocket.connect(port);
});

afterAll(async () => {
  socket.close();
  await drift.stop();
  await close(backend);
  await mongo.stop();
});

async function mutate(mode: string) {
  await rawRequest(backendPort, "/__mutate", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: Buffer.from(JSON.stringify({ mode })),
  });
}

async function getUsers(ids: number[]) {
  for (const id of ids) expect((await rawRequest(port, `/users/${id}`)).status).toBe(200);
}

describe("demo flow", () => {
  it("1. learns from traffic, then announces the contract is stable", async () => {
    await getUsers([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    await socket.waitFor((m) => m.type === "contract:stable" && m.endpointKey === USER);

    const endpoints = (await getJson(port, "/__drift/api/endpoints")) as { endpointKey: string; state: string }[];
    expect(endpoints.find((e) => e.endpointKey === USER)).toMatchObject({ state: "stable", sampleCount: 10, learningSamples: 10 });
  });

  it("2. shows the learned contract in a readable form", async () => {
    const contract = (await getJson(port, `/__drift/api/contracts/${encodeURIComponent(USER)}`)) as { shape: string };
    expect(contract.shape).toContain("  age: number\n");
    expect(contract.shape).toContain("  phone?: string\n"); // only some users have one
    expect(contract.shape).toMatch(/ {2}manager: \{[\s\S]*\} \| null/); // user 1 has no manager
  });

  it("3. a backend change shows up as a live alert within a second", async () => {
    await mutate("age_to_string");
    const sentAt = Date.now();
    await getUsers([1]);
    const alert = await socket.waitFor((m) => m.type === "drift:new", 1000);

    expect(Date.now() - sentAt).toBeLessThan(1000);
    expect(alert).toMatchObject({ event: { endpointKey: USER, kind: "type_changed", path: "$.age", expected: "number", actual: "string" } });
  });

  it("4. repeats are counted on the same event, and stats show how many responses are affected", async () => {
    await getUsers([2, 3, 4]);
    await socket.waitFor((m) => m.type === "drift:update" && m.event.occurrenceCount === 4, 2500);

    const events = (await getJson(port, "/__drift/api/events?resolved=false")) as { occurrenceCount: number }[];
    expect(events).toHaveLength(1);
    expect(events[0]?.occurrenceCount).toBe(4);

    const endpoints = (await getJson(port, "/__drift/api/endpoints")) as { endpointKey: string }[];
    expect(endpoints.find((e) => e.endpointKey === USER)).toMatchObject({ totalResponses: 4, affectedResponses: 4 });
  });

  it("5. every mutation mode is detected as the right kind of drift", async () => {
    const expected: [string, string, string][] = [
      ["rename_name", "field_missing", "$.name"],
      ["age_null", "became_nullable", "$.age"],
      ["drop_field", "field_missing", "$.email"],
      ["new_field", "new_field", "$.nickname"],
    ];
    for (const [mode, kind, path] of expected) {
      await mutate(mode);
      await getUsers([5]);
      await socket.waitFor((m) => m.type === "drift:new" && m.event.kind === kind && m.event.path === path);
    }
    await mutate("none");
  });

  it("6. resolving an event removes it from the open feed", async () => {
    const before = (await getJson(port, "/__drift/api/events?resolved=false")) as { fingerprint: string }[];
    expect(before.length).toBeGreaterThan(0);
    for (const e of before) {
      expect((await postJson(port, `/__drift/api/events/${e.fingerprint}/resolve`)).status).toBe(200);
    }
    expect(await getJson(port, "/__drift/api/events?resolved=false")).toEqual([]);
  });

  it("7. healthy endpoints stay quiet", async () => {
    for (let id = 1; id <= 5; id++) await rawRequest(port, `/products/${id}`);
    const endpoints = (await getJson(port, "/__drift/api/endpoints")) as { endpointKey: string }[];
    expect(endpoints.map((e) => e.endpointKey)).toContain("GET /products/:id 200");
    const open = (await getJson(port, "/__drift/api/events?resolved=false")) as { endpointKey: string }[];
    expect(open.filter((e) => e.endpointKey.includes("products"))).toEqual([]);
  });
});

describe("dashboard hosting", () => {
  it("serves the dashboard and falls back to index.html for app routes", async () => {
    for (const path of ["/__drift/", "/__drift/endpoints/whatever"]) {
      const res = await rawRequest(port, path);
      expect(res.status).toBe(200);
      expect(res.body.toString()).toContain("<title>Drift</title>");
    }
  });

  it("returns JSON 404s for unknown API routes instead of the page", async () => {
    const res = await rawRequest(port, "/__drift/api/nope");
    expect(res.status).toBe(404);
    expect(JSON.parse(res.body.toString())).toEqual({ error: "unknown API route" });
  });

  it("returns 404 for unknown contracts", async () => {
    expect((await rawRequest(port, `/__drift/api/contracts/${encodeURIComponent("GET /nope 200")}`)).status).toBe(404);
  });
});
