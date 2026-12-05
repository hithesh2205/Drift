import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG, loadConfig, resolveConfig } from "../src/config.js";

describe("resolveConfig", () => {
  it("fills in defaults", () => {
    expect(resolveConfig({ target: "http://localhost:5000" })).toEqual({ ...DEFAULT_CONFIG, target: "http://localhost:5000" });
  });

  it("requires a valid http(s) target", () => {
    expect(() => resolveConfig({})).toThrow(/target/);
    expect(() => resolveConfig({ target: "not a url" })).toThrow(/target/);
    expect(() => resolveConfig({ target: "ftp://example.com" })).toThrow(/http or https/);
  });

  it("reports every invalid field at once", () => {
    const attempt = () =>
      resolveConfig({ target: "http://x", port: 70000, learningSamples: 0, sampleRate: 1.5, reportNewFields: "yes", pathRules: [{ pattern: 1 }] });
    expect(attempt).toThrow(/port[\s\S]*learningSamples[\s\S]*sampleRate[\s\S]*reportNewFields[\s\S]*pathRules/);
  });

  it("rejects non-objects", () => {
    expect(() => resolveConfig([])).toThrow(/JSON object/);
    expect(() => resolveConfig(null)).toThrow(/JSON object/);
  });
});

describe("loadConfig", () => {
  it("reads the file and lets env vars override it", () => {
    const dir = mkdtempSync(join(tmpdir(), "drift-config-"));
    const file = join(dir, "drift.config.json");
    writeFileSync(file, JSON.stringify({ target: "http://from-file:1", learningSamples: 5 }));

    expect(loadConfig(file, {})).toMatchObject({ target: "http://from-file:1", learningSamples: 5, port: 4000 });
    expect(loadConfig(file, { DRIFT_TARGET: "http://from-env:2", DRIFT_PORT: "4100" })).toMatchObject({
      target: "http://from-env:2",
      port: 4100,
      learningSamples: 5,
    });
  });

  it("works with env vars alone when there is no file", () => {
    expect(loadConfig("does-not-exist.json", { DRIFT_TARGET: "http://env-only:3" }).target).toBe("http://env-only:3");
  });
});
