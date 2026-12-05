import { spawn, type ChildProcess } from "node:child_process";
import { writeFileSync } from "node:fs";
import os from "node:os";
import autocannon from "autocannon";

/**
 * Benchmark: how much does Drift cost?
 *
 *   npm run build && npm run bench
 *
 * Two questions, measured separately:
 *
 * 1. Added latency. Requests are sent at a fixed rate that nothing saturates,
 *    so latency is the real time per request (not time spent queueing).
 *    This is the number to quote.
 *
 * 2. Max throughput. As fast as possible, compared against a minimal
 *    node:http proxy, to separate "any proxy hop" from "what Drift adds".
 *
 * Laptop numbers are noisy (CPU boost/throttling, OS timers, GC), so every
 * scenario runs ROUNDS times, interleaved, and we report the median.
 *
 * The backend, the baseline proxy and Drift run as separate processes, so the
 * load generator (autocannon, in this process) doesn't share their event loop.
 * Drift runs without MongoDB: database writes are off the request path anyway.
 */

const PORTS = { backend: 5100, minimalProxy: 4200, drift: 4100 };
const DURATION_S = Number(process.env.BENCH_DURATION ?? 8);
const ROUNDS = Number(process.env.BENCH_ROUNDS ?? 3);
const WARMUP_S = 3;
const FIXED_RATE = 500; // requests per second, total
const FIXED_RATE_CONNECTIONS = 10;
const MAX_CONNECTIONS = 50;

interface Row {
  scenario: string;
  reqPerSec: number;
  p50: number;
  p90: number;
  p99: number;
}

const children: ChildProcess[] = [];
function startProcess(script: string, args: string[], env: Record<string, string>): void {
  children.push(spawn(process.execPath, [script, ...args], { env: { ...process.env, ...env }, stdio: "ignore" }));
}

async function waitFor(url: string): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      await fetch(url);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error(`nothing answered at ${url}`);
}

type Mode = "fixed" | "max";

async function runOnce(scenario: string, url: string, mode: Mode): Promise<Row> {
  const options =
    mode === "fixed"
      ? { url, connections: FIXED_RATE_CONNECTIONS, overallRate: FIXED_RATE }
      : { url, connections: MAX_CONNECTIONS };
  const result = await autocannon({ ...options, duration: DURATION_S });
  if (result.errors > 0 || result.non2xx > 0) throw new Error(`${scenario}: ${result.errors} errors, ${result.non2xx} non-2xx`);
  return { scenario, reqPerSec: Math.round(result.requests.average), p50: result.latency.p50, p90: result.latency.p90, p99: result.latency.p99 };
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

/** Run each scenario ROUNDS times, round-robin, and keep the median of each number. */
async function measureAll(mode: Mode, scenarios: [name: string, url: string][]): Promise<Row[]> {
  for (const [, url] of scenarios) {
    await autocannon({ url, connections: 10, duration: WARMUP_S }); // JIT warm-up; also lets Drift finish learning
  }
  const runs = new Map<string, Row[]>(scenarios.map(([name]) => [name, []]));
  for (let round = 1; round <= ROUNDS; round++) {
    for (const [name, url] of scenarios) {
      const row = await runOnce(name, url, mode);
      runs.get(name)!.push(row);
      console.log(`  round ${round}  ${name.padEnd(46)} ${String(row.reqPerSec).padStart(6)} req/s   p50 ${row.p50} ms   p99 ${row.p99} ms`);
    }
  }
  return scenarios.map(([name]) => {
    const rows = runs.get(name)!;
    return {
      scenario: name,
      reqPerSec: median(rows.map((r) => r.reqPerSec)),
      p50: median(rows.map((r) => r.p50)),
      p90: median(rows.map((r) => r.p90)),
      p99: median(rows.map((r) => r.p99)),
    };
  });
}

function table(rows: Row[]): string[] {
  return [
    "| Scenario | Req/s | p50 (ms) | p90 (ms) | p99 (ms) |",
    "|---|---:|---:|---:|---:|",
    ...rows.map((r) => `| ${r.scenario} | ${r.reqPerSec} | ${r.p50} | ${r.p90} | ${r.p99} |`),
  ];
}

const plus = (a: number, b: number) => `${a - b >= 0 ? "+" : ""}${(a - b).toFixed(1)} ms`;

startProcess("dist/bench/backend.js", [], { PORT: String(PORTS.backend) });
startProcess("dist/bench/minimalProxy.js", [], { PORT: String(PORTS.minimalProxy), TARGET_PORT: String(PORTS.backend) });
// "no-config-file": Drift uses env vars only, so it runs memory-only.
startProcess("dist/src/index.js", ["no-config-file"], {
  DRIFT_TARGET: `http://127.0.0.1:${PORTS.backend}`,
  DRIFT_PORT: String(PORTS.drift),
});

try {
  const backend = `http://127.0.0.1:${PORTS.backend}`;
  const minimal = `http://127.0.0.1:${PORTS.minimalProxy}`;
  const drift = `http://127.0.0.1:${PORTS.drift}`;
  await waitFor(`${backend}/users`);
  await waitFor(`${minimal}/users`);
  await waitFor(`${drift}/__drift/health`);

  console.log(`\n1. Latency at a fixed ${FIXED_RATE} req/s (${FIXED_RATE_CONNECTIONS} connections, ${DURATION_S}s per run, ${ROUNDS} rounds)`);
  const fixed = await measureAll("fixed", [
    ["A. direct to backend", `${backend}/users`],
    ["B. minimal node:http proxy (baseline)", `${minimal}/users`],
    ["C. Drift, JSON analyzed", `${drift}/users`],
  ]);

  console.log(`\n2. Max throughput (${MAX_CONNECTIONS} connections, ${DURATION_S}s per run, ${ROUNDS} rounds)`);
  const max = await measureAll("max", [
    ["A. direct to backend", `${backend}/users`],
    ["B. minimal node:http proxy (baseline)", `${minimal}/users`],
    ["C. Drift, not analyzed (text/plain)", `${drift}/users.txt`],
    ["D. Drift, JSON analyzed", `${drift}/users`],
  ]);
  await fetch(`${backend}/drift`, { method: "POST" });
  max.push(...(await measureAll("max", [["E. Drift, JSON analyzed, every response drifting", `${drift}/users`]])));

  const [fa, fb, fc] = fixed as [Row, Row, Row];
  const report = [
    "# Benchmark results",
    "",
    `Machine: ${os.cpus()[0]?.model.trim() ?? "unknown CPU"}, ${os.cpus().length} logical cores, ${Math.round(os.totalmem() / 2 ** 30)} GB RAM, Node ${process.version}, ${os.platform()}.`,
    `Tool: autocannon. Body: ~2 KB JSON. Each number is the median of ${ROUNDS} interleaved ${DURATION_S}s runs.`,
    `Date: ${new Date().toISOString().slice(0, 10)}. Reproduce with \`npm run build && npm run bench\`.`,
    "",
    `## 1. Added latency at a steady ${FIXED_RATE} req/s`,
    "",
    ...table(fixed),
    "",
    `Drift adds **${plus(fc.p50, fa.p50)} at p50 and ${plus(fc.p99, fa.p99)} at p99** compared to calling the backend directly.`,
    `A minimal proxy that does nothing adds ${plus(fb.p50, fa.p50)} at p50 and ${plus(fb.p99, fa.p99)} at p99, so most of that is the proxy hop itself.`,
    "",
    `## 2. Max throughput`,
    "",
    ...table(max),
    "",
    "Max throughput on a laptop is noisy (CPU boost and throttling change it a lot between runs), so read",
    "these as rough. Most of the gap to \"direct\" is the proxy hop itself: a proxy handles two connections",
    "per request, and here every process shares one CPU with the load generator. Section 1 is the number to quote.",
    "",
  ].join("\n");
  writeFileSync("bench/results.md", report);
  console.log(`\nWrote bench/results.md`);
} finally {
  for (const child of children) child.kill();
}
