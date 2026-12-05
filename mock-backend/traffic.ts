import { configureDriftUsage, trackUsage } from "../client-sdk/trackUsage.js";

/**
 * Demo traffic: behaves like a small frontend calling the mock backend
 * *through Drift*. Stop it with Ctrl+C.
 *
 *   node dist/mock-backend/traffic.js            (defaults to http://localhost:4000)
 *   DRIFT_URL=http://localhost:4000 node dist/mock-backend/traffic.js
 *
 * It also uses the client SDK, like a real frontend would: the "profile page"
 * below reads only name, age and address.city. So after a mutation, drift in
 * those fields shows as "used by UI" in the dashboard, while drift in fields
 * this UI never reads (email, phone) does not.
 */

const driftUrl = process.env.DRIFT_URL ?? "http://localhost:4000";
const intervalMs = Number(process.env.INTERVAL_MS ?? 100);
configureDriftUsage({ driftUrl, flushIntervalMs: 2000 });

const randomInt = (max: number) => 1 + Math.floor(Math.random() * max);

/** A fake page: fetches data and returns the text it would render. */
type Page = () => Promise<string>;

async function getJson(path: string): Promise<unknown> {
  const res = await fetch(driftUrl + path);
  return res.json();
}

// What each "page" of the fake frontend reads from its response.
const pages: Page[] = [
  async function profilePage() {
    const path = `/users/${randomInt(10)}`;
    const user = trackUsage(path, (await getJson(path)) as { name: string; age: number; address: { city: string } });
    return `${user.name} (${user.age}) from ${user.address.city}`;
  },
  async function userListPage() {
    const users = trackUsage("/users", (await getJson("/users")) as { name: string }[]);
    return users.map((u) => u.name).join(", ");
  },
  async function productPage() {
    const path = `/products/${randomInt(5)}`;
    const product = trackUsage(path, (await getJson(path)) as { title: string; price: number });
    return `${product.title}: ${product.price}`;
  },
];

let sent = 0;
let failed = 0;

async function visitRandomPage(): Promise<void> {
  try {
    await pages[Math.floor(Math.random() * pages.length)]!();
    sent++;
  } catch {
    failed++;
  }
}

console.log(`[traffic] visiting a page every ${intervalMs}ms through ${driftUrl}`);
setInterval(() => void visitRandomPage(), intervalMs);
setInterval(() => console.log(`[traffic] ${sent} requests, ${failed} failed`), 5000);
