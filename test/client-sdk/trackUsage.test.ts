import { beforeEach, describe, expect, it, vi } from "vitest";
import { configureDriftUsage, flushUsage, resetUsageTracking, trackUsage } from "../../client-sdk/trackUsage.js";
import { compare } from "../../src/core/compare.js";
import { infer } from "../../src/core/infer.js";

/** Collects what the SDK would send to Drift. */
let sent: { url: string; reports: { endpoint: string; paths: string[] }[] }[];

beforeEach(() => {
  resetUsageTracking();
  sent = [];
  configureDriftUsage({
    driftUrl: "http://drift.test",
    flushIntervalMs: 60_000, // tests flush by hand
    send: async (url, body) => {
      sent.push({ url, ...(JSON.parse(body) as { reports: { endpoint: string; paths: string[] }[] }) });
    },
  });
});

async function reportedPaths(): Promise<string[]> {
  await flushUsage();
  return sent.flatMap((s) => s.reports.flatMap((r) => r.paths)).sort();
}

const user = () => ({
  id: 1,
  name: "Asha",
  email: "asha@example.com",
  address: { city: "Pune", zip: "411001" },
  tags: ["a", "b"],
  orders: [{ id: 10, total: 99 }, { id: 11, total: 5 }],
  "first name": "Asha",
});

describe("trackUsage", () => {
  it("records exactly the fields that are read", async () => {
    const data = trackUsage("/users/1", user());
    void data.name;
    void data.address.city;
    expect(await reportedPaths()).toEqual(["$.address", "$.address.city", "$.name"]);
  });

  it("behaves like the original data", () => {
    const data = trackUsage("/users/1", user());
    expect(data.name).toBe("Asha");
    expect(data.orders.map((o) => o.total)).toEqual([99, 5]);
    expect(data.tags.length).toBe(2);
    expect(Object.keys(data)).toContain("email");
    expect(JSON.parse(JSON.stringify(data))).toEqual(user());
  });

  it("uses [*] for array elements, and array methods work", async () => {
    const data = trackUsage("/users/1", user());
    void data.orders.map((o) => o.total);
    void data.tags[0];
    expect(await reportedPaths()).toEqual(["$.orders", "$.orders[*]", "$.orders[*].total", "$.tags", "$.tags[*]"]);
  });

  it("works when the response itself is an array", async () => {
    const list = trackUsage("/users", [user(), user()]);
    void list.map((u) => u.name);
    expect(await reportedPaths()).toEqual(["$[*]", "$[*].name"]);
  });

  it("does not count .length, methods or symbols as fields", async () => {
    const data = trackUsage("/users/1", user());
    void data.tags.length;
    void data.hasOwnProperty("x");
    void String(data.id);
    expect(await reportedPaths()).toEqual(["$.id", "$.tags"]);
  });

  it("keeps object identity stable (data.address === data.address)", () => {
    const data = trackUsage("/users/1", user());
    expect(data.address).toBe(data.address);
  });

  it("works with frozen data", () => {
    const frozen = Object.freeze({ address: Object.freeze({ city: "Pune" }) });
    const data = trackUsage("/x", frozen);
    expect(data.address.city).toBe("Pune");
  });

  it("returns primitives and null untouched", () => {
    expect(trackUsage("/x", 5)).toBe(5);
    expect(trackUsage("/x", null)).toBe(null);
  });

  it("produces the same path format as the server's drift findings", async () => {
    // Break every field, let the server report paths, read every field on the client: they must match.
    const original = user();
    const broken = JSON.parse(JSON.stringify(original), (_k, v: unknown) => (typeof v === "string" ? 1 : v)) as unknown;
    const serverPaths = compare(infer(original), broken).map((f) => f.path);

    const data = trackUsage("/users/1", original);
    void data["first name"];
    void data.name;
    void data.email;
    void data.address.city;
    void data.address.zip;
    void data.tags[0];
    const clientPaths = await reportedPaths();

    for (const path of serverPaths) expect(clientPaths).toContain(path);
  });
});

describe("sending reports", () => {
  it("batches paths per endpoint and sends each path only once", async () => {
    const a = trackUsage("/users/1", user());
    const b = trackUsage("/users/2", user());
    void a.name;
    void b.name;
    void trackUsage("/users/1", user()).name; // read again: already reported

    await flushUsage();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe("http://drift.test/__drift/api/usage");
    expect(sent[0]?.reports).toEqual([
      { endpoint: "/users/1", paths: ["$.name"] },
      { endpoint: "/users/2", paths: ["$.name"] },
    ]);

    await flushUsage();
    expect(sent).toHaveLength(1); // nothing new
  });

  it("flushes on a timer", async () => {
    vi.useFakeTimers();
    try {
      configureDriftUsage({ flushIntervalMs: 1000 });
      void trackUsage("/users/1", user()).name;
      expect(sent).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1000);
      expect(sent).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("never throws into the app if Drift is unreachable, and retries later", async () => {
    configureDriftUsage({ send: () => Promise.reject(new Error("offline")) });
    void trackUsage("/users/1", user()).name;
    await expect(flushUsage()).resolves.toBeUndefined();

    // Drift is back: the path is reported the next time the UI reads it
    configureDriftUsage({ send: async (url, body) => void sent.push({ url, ...JSON.parse(body) }) });
    void trackUsage("/users/1", user()).name;
    expect(await reportedPaths()).toEqual(["$.name"]);
  });
});
