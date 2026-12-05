import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { formatReport, parseSamplesFile, runCheck, sampleEndpointKey, type Sample } from "../../src/cli/check.js";
import { runCli } from "../../src/cli/main.js";
import { parseContractsFile, toContractsFile } from "../../src/contracts/exportFile.js";
import { ContractStore } from "../../src/contracts/store.js";
import { infer } from "../../src/core/infer.js";
import type { SchemaNode } from "../../src/core/types.js";

const USER = "GET /users/:id 200";
const contracts = new Map<string, SchemaNode>([[USER, infer({ id: 1, name: "Asha", age: 28 })]]);

function sample(body: unknown, endpoint = "GET /users/42", source = "user.json"): Sample {
  return { endpoint, status: 200, body, source };
}

describe("sampleEndpointKey", () => {
  it("normalizes method + path the same way the proxy does", () => {
    expect(sampleEndpointKey("GET /users/42", 200)).toBe(USER);
    expect(sampleEndpointKey("get /users/42?x=1", 200)).toBe(USER);
    expect(sampleEndpointKey("POST /orders", 201)).toBe("POST /orders 201");
  });

  it("uses full endpoint keys as given", () => {
    expect(sampleEndpointKey(USER, 404)).toBe(USER);
  });
});

describe("runCheck", () => {
  it("passes when samples match", () => {
    const report = runCheck(contracts, [sample({ id: 2, name: "Ravi", age: 30 })]);
    expect(report).toMatchObject({ passed: true, breakingCount: 0, results: [{ outcome: "ok" }] });
  });

  it("fails on breaking drift", () => {
    const report = runCheck(contracts, [sample({ id: 2, name: "Ravi", age: "30" })]);
    expect(report.passed).toBe(false);
    expect(report.breakingCount).toBe(1);
    expect(report.results[0]).toMatchObject({ outcome: "drift", findings: [{ kind: "type_changed", path: "$.age" }] });
  });

  it("skips endpoints without a contract instead of failing", () => {
    const report = runCheck(contracts, [sample({}, "GET /orders/1")]);
    expect(report).toMatchObject({ passed: true, results: [{ outcome: "no-contract", endpointKey: "GET /orders/:id 200" }] });
  });

  it("lists new fields only when asked, and never fails on them", () => {
    const body = { id: 2, name: "Ravi", age: 30, nickname: "R" };
    expect(runCheck(contracts, [sample(body)]).results[0]?.findings).toEqual([]);
    const report = runCheck(contracts, [sample(body)], { reportNewFields: true });
    expect(report.passed).toBe(true);
    expect(report.results[0]?.findings).toMatchObject([{ kind: "new_field", severity: "info" }]);
  });
});

describe("formatReport", () => {
  it("prints one line per sample, the findings, and a summary", () => {
    const report = runCheck(contracts, [
      sample({ id: 1, name: "a", age: 1 }, "GET /users/1", "ok.json"),
      sample({ id: 1, age: null }, "GET /users/2", "bad.json"),
      sample({}, "GET /orders/1", "order.json"),
    ]);
    const text = formatReport(report);
    expect(text).toContain("drift check: 3 sample(s) against 1 contract(s)");
    expect(text).toMatch(/ok {4}GET \/users\/:id 200 +ok\.json/);
    expect(text).toMatch(/FAIL {2}GET \/users\/:id 200 +bad\.json/);
    expect(text).toContain("field_missing");
    expect(text).toContain("became_nullable");
    expect(text).toContain("skip  GET /orders/:id 200");
    expect(text).toContain("FAILED: 2 breaking finding(s) in 1 sample(s), 1 skipped");
  });
});

describe("parseSamplesFile", () => {
  it("accepts one sample or a list, defaulting status to 200", () => {
    expect(parseSamplesFile({ endpoint: "GET /a", body: 1 }, "a.json")).toEqual([{ endpoint: "GET /a", status: 200, body: 1, source: "a.json" }]);
    expect(parseSamplesFile([{ endpoint: "GET /a", body: 1 }, { endpoint: "GET /b", status: 201, body: null }], "x.json").map((s) => s.source)).toEqual([
      "x.json#0",
      "x.json#1",
    ]);
  });

  it("rejects files that aren't samples", () => {
    expect(() => parseSamplesFile({ body: 1 }, "a.json")).toThrow(/a\.json/);
    expect(() => parseSamplesFile({ endpoint: "GET /a" }, "a.json")).toThrow();
  });
});

describe("contracts file", () => {
  it("round-trips through JSON, exporting only stable contracts", () => {
    const store = new ContractStore({ learningSamples: 1, compare: {} });
    store.observe(USER, { id: 1, "constructor": "x" });
    const learning = new ContractStore({ learningSamples: 5, compare: {} });
    learning.observe("GET /other 200", { a: 1 });

    const file = JSON.parse(JSON.stringify(toContractsFile([...store.list(), ...learning.list()]))) as unknown;
    const loaded = parseContractsFile(file);
    expect([...loaded.keys()]).toEqual([USER]);
    // restored as null-prototype maps, so "constructor" still works as a normal key
    expect(Object.getPrototypeOf(loaded.get(USER)!.properties)).toBeNull();
  });

  it("rejects other JSON", () => {
    expect(() => parseContractsFile({ hello: 1 })).toThrow(/not a Drift contracts file/);
  });
});

describe("runCli (drift check)", () => {
  function setup(samples: Record<string, unknown>) {
    const dir = mkdtempSync(join(tmpdir(), "drift-check-"));
    const contractsFile = join(dir, "contracts.json");
    const store = new ContractStore({ learningSamples: 1, compare: {} });
    store.observe(USER, { id: 1, name: "Asha", age: 28 });
    writeFileSync(contractsFile, JSON.stringify(toContractsFile(store.list())));

    const samplesDir = join(dir, "samples");
    mkdirSync(join(samplesDir, "nested"), { recursive: true });
    for (const [name, content] of Object.entries(samples)) writeFileSync(join(samplesDir, name), JSON.stringify(content));
    return { contractsFile, samplesDir };
  }

  async function run(args: string[]) {
    const output: string[] = [];
    const code = await runCli(args, (text) => output.push(text));
    return { code, output: output.join("\n") };
  }

  it("exits 0 when nothing breaks", async () => {
    const { contractsFile, samplesDir } = setup({ "user.json": { endpoint: "GET /users/1", body: { id: 1, name: "a", age: 2 } } });
    const { code, output } = await run(["check", "--contracts", contractsFile, "--samples", samplesDir]);
    expect(code).toBe(0);
    expect(output).toContain("PASSED");
  });

  it("exits 1 on breaking drift, reading samples from subfolders too", async () => {
    const { contractsFile, samplesDir } = setup({
      "user.json": { endpoint: "GET /users/1", body: { id: 1, name: "a", age: 2 } },
      "nested/broken.json": { endpoint: "GET /users/2", body: { id: 2, name: "b", age: "2" } },
    });
    const { code, output } = await run(["check", "--contracts", contractsFile, "--samples", samplesDir]);
    expect(code).toBe(1);
    expect(output).toContain("nested/broken.json");
    expect(output).toContain("FAILED");
  });

  it("exits 2 on bad usage or bad input", async () => {
    expect((await run([])).code).toBe(2);
    expect((await run(["check"])).code).toBe(2);
    expect((await run(["check", "--bogus"])).code).toBe(2);
    expect((await run(["check", "--contracts", "missing.json", "--samples", "."])).code).toBe(2);

    const { contractsFile, samplesDir } = setup({});
    const empty = await run(["check", "--contracts", contractsFile, "--samples", samplesDir]);
    expect(empty).toMatchObject({ code: 2, output: expect.stringContaining("no .json samples") });
  });
});
