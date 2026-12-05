import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { configureDriftUsage, flushUsage, resetUsageTracking, trackUsage } from "../../client-sdk/trackUsage.js";
import { createMockBackend } from "../../mock-backend/server.js";
import { runCli } from "../../src/cli/main.js";
import { resolveConfig } from "../../src/config.js";
import { createDrift, type Drift } from "../../src/drift.js";
import { silentLogger } from "../../src/logger.js";
import { close, getJson, listen, rawRequest } from "../helpers/http.js";
import { TestMongo } from "../helpers/mongo.js";
import { TestSocket } from "../helpers/ws.js";

/**
 * Phase 5 acceptance tests:
 *  - consumer-driven drift: drift in fields the UI reads is flagged "used by UI"
 *  - CI mode: contracts exported from a running Drift fail `drift check` on drifted samples
 */

const mongo = new TestMongo();
const backend = http.createServer(createMockBackend());
let backendPort: number;
let drift: Drift;
let port: number;
let socket: TestSocket;

const USER = "GET /users/:id 200";

beforeAll(async () => {
  await mongo.start();
  backendPort = await listen(backend);
  drift = createDrift(
    resolveConfig({ target: `http://127.0.0.1:${backendPort}`, learningSamples: 5, mongoUri: mongo.freshUri() }),
    { logger: silentLogger },
  );
  ({ port } = await drift.start(0));
  socket = await TestSocket.connect(port);

  // The SDK, pointed at this Drift, like a frontend would be
  resetUsageTracking();
  configureDriftUsage({ driftUrl: `http://127.0.0.1:${port}`, flushIntervalMs: 60_000 });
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

/** A fake "profile page": fetches a user through Drift and reads name + age only. */
async function visitProfilePage(id: number): Promise<string> {
  const res = await fetch(`http://127.0.0.1:${port}/users/${id}`);
  const user = trackUsage(`/users/${id}`, (await res.json()) as { name: string; age: number });
  return `${user.name} (${user.age})`;
}

describe("consumer-driven drift", () => {
  it("learns the contract and what the UI reads", async () => {
    for (let id = 1; id <= 5; id++) await visitProfilePage(id);
    await flushUsage();
    await socket.waitFor((m) => m.type === "contract:stable" && m.endpointKey === USER);
  });

  it("flags drift in a field the UI reads as 'used by UI'", async () => {
    await mutate("age_to_string");
    await visitProfilePage(1);
    const alert = await socket.waitFor((m) => m.type === "drift:new" && m.event.path === "$.age");
    expect(alert).toMatchObject({ event: { usedByClient: true } });
  });

  it("does not flag drift in a field the UI never reads", async () => {
    await mutate("drop_field"); // removes email, which the profile page doesn't show
    await visitProfilePage(2);
    const alert = await socket.waitFor((m) => m.type === "drift:new" && m.event.path === "$.email");
    expect(alert).toMatchObject({ event: { usedByClient: false } });
  });

  it("flags an existing event when the UI later turns out to read that field", async () => {
    // The backend is fixed, but the $.email event is still open. Now a settings
    // page that shows the email is used for the first time.
    await mutate("none");
    const res = await fetch(`http://127.0.0.1:${port}/users/3`);
    void trackUsage("/users/3", (await res.json()) as { email?: string }).email;
    await flushUsage();

    const update = await socket.waitFor((m) => m.type === "drift:update" && m.event.path === "$.email" && m.event.usedByClient, 2500);
    expect(update).toBeDefined();
    const events = (await getJson(port, "/__drift/api/events?resolved=false")) as { path: string; usedByClient: boolean }[];
    expect(events.find((e) => e.path === "$.email")?.usedByClient).toBe(true);
  });

  it("answers CORS preflight and rejects bad reports", async () => {
    const preflight = await rawRequest(port, "/__drift/api/usage", { method: "OPTIONS" });
    expect(preflight.status).toBe(204);
    expect(preflight.rawHeaders).toContain("Access-Control-Allow-Origin");

    const bad = await rawRequest(port, "/__drift/api/usage", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: Buffer.from(JSON.stringify({ reports: [{ endpoint: "/x", paths: ["not-a-path"] }] })),
    });
    expect(bad.status).toBe(400);
  });

  it("saves usage to MongoDB", async () => {
    await drift.persistence.flush();
    const paths = await drift.database!.models.FieldUsage.find({ endpointKey: USER }).distinct("path");
    expect(paths.sort()).toEqual(["$.age", "$.email", "$.name"]);
  });
});

describe("CI mode with exported contracts", () => {
  it("exports stable contracts and `drift check` fails on drifted samples", async () => {
    const exported = await getJson(port, "/__drift/api/contracts?export=1");
    expect(exported).toMatchObject({ format: "drift-contracts", version: 1 });

    const dir = mkdtempSync(join(tmpdir(), "drift-ci-"));
    const contractsFile = join(dir, "drift-contracts.json");
    writeFileSync(contractsFile, JSON.stringify(exported));

    // Record "today's" responses, the way a CI job against staging would
    mkdirSync(join(dir, "samples"));
    const record = async (name: string, id: number) => {
      const body = await getJson(backendPort, `/users/${id}`);
      writeFileSync(join(dir, "samples", name), JSON.stringify({ endpoint: `GET /users/${id}`, status: 200, body }));
    };

    await record("user-1.json", 1);
    const output: string[] = [];
    const args = ["check", "--contracts", contractsFile, "--samples", join(dir, "samples")];
    expect(await runCli(args, (t) => output.push(t))).toBe(0);

    await mutate("age_null");
    await record("user-2.json", 2);
    expect(await runCli(args, (t) => output.push(t))).toBe(1);
    expect(output.join("\n")).toContain("became_nullable");
    await mutate("none");
  });
});
