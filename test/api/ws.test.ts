import http from "node:http";
import WebSocket from "ws";
import { afterEach, describe, expect, it } from "vitest";
import { Broadcaster } from "../../src/api/ws.js";
import type { DriftEvent } from "../../src/core/types.js";
import { close, listen } from "../helpers/http.js";
import { TestSocket } from "../helpers/ws.js";

function event(occurrenceCount: number, fingerprint = "fp-1"): DriftEvent {
  return {
    fingerprint,
    endpointKey: "GET /users/:id 200",
    kind: "type_changed",
    severity: "breaking",
    path: "$.age",
    expected: "number",
    actual: "string",
    firstSeenAt: new Date(0),
    lastSeenAt: new Date(0),
    occurrenceCount,
    resolved: false,
    usedByClient: false,
  };
}

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function setup(throttleMs = 200) {
  const server = http.createServer();
  const broadcaster = new Broadcaster("/__drift/ws", throttleMs);
  broadcaster.attach(server);
  const port = await listen(server);
  cleanups.push(() => close(server), () => broadcaster.close());
  const client = await TestSocket.connect(port);
  cleanups.push(() => client.close());
  return { broadcaster, client, port };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("Broadcaster", () => {
  it("sends new events to connected clients", async () => {
    const { broadcaster, client } = await setup();
    broadcaster.newEvent(event(1));
    const message = await client.waitFor((m) => m.type === "drift:new");
    expect(message).toMatchObject({ type: "drift:new", event: { fingerprint: "fp-1", occurrenceCount: 1 } });
  });

  it("throttles updates per fingerprint, but always delivers the latest count", async () => {
    const { broadcaster, client } = await setup(200);
    broadcaster.newEvent(event(1));
    for (let count = 2; count <= 6; count++) broadcaster.updatedEvent(event(count));

    await sleep(100);
    expect(client.messages.map((m) => m.type)).toEqual(["drift:new"]); // inside the window: nothing yet

    await sleep(200);
    const updates = client.messages.filter((m) => m.type === "drift:update");
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({ event: { occurrenceCount: 6 } });
  });

  it("does not hold back updates for a different fingerprint", async () => {
    const { broadcaster, client } = await setup(1000);
    broadcaster.newEvent(event(1, "a"));
    broadcaster.updatedEvent(event(1, "b")); // "b" has never been sent: goes out now
    await client.waitFor((m) => m.type === "drift:update" && m.event.fingerprint === "b", 300);
  });

  it("sends an update right away once the window has passed", async () => {
    const { broadcaster, client } = await setup(100);
    broadcaster.newEvent(event(1));
    await sleep(150);
    broadcaster.updatedEvent(event(2));
    await client.waitFor((m) => m.type === "drift:update", 50);
  });

  it("sends contract:stable", async () => {
    const { broadcaster, client } = await setup();
    broadcaster.contractStable({
      endpointKey: "GET /a 200",
      state: "stable",
      sampleCount: 20,
      schema: { types: {}, count: 0 },
      source: "inferred",
      updatedAt: new Date(),
    });
    expect(await client.waitFor((m) => m.type === "contract:stable")).toEqual({
      type: "contract:stable",
      endpointKey: "GET /a 200",
      sampleCount: 20,
    });
  });

  it("refuses WebSocket connections on other paths", async () => {
    const { port } = await setup();
    const other = new WebSocket(`ws://127.0.0.1:${port}/some/backend/socket`);
    await expect(new Promise((_resolve, reject) => other.once("error", reject))).rejects.toThrow();
  });

  it("close() disconnects clients", async () => {
    const { broadcaster, client } = await setup();
    expect(broadcaster.clientCount).toBe(1);
    await broadcaster.close();
    expect(broadcaster.clientCount).toBe(0);
    client.close();
  });
});
