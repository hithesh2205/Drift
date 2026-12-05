#!/usr/bin/env node
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { parseContractsFile } from "../contracts/exportFile.js";
import { formatReport, parseSamplesFile, runCheck, type Sample } from "./check.js";

const USAGE = `
Usage: drift check --contracts <file> --samples <dir> [--new-fields]

  --contracts   contracts file (download from /__drift/api/contracts?export=1)
  --samples     folder of .json files: { "endpoint": "GET /users/42", "status": 200, "body": {...} }
  --new-fields  also list fields the contract has never seen (never fails the check)

Exit code: 0 = no breaking drift, 1 = breaking drift found, 2 = bad input.
`.trim();

/** Every .json file under a folder, sorted so the report order is stable. */
async function loadSamples(dir: string): Promise<Sample[]> {
  const files = (await readdir(dir, { recursive: true }))
    .filter((file) => file.endsWith(".json"))
    .sort();
  const samples: Sample[] = [];
  for (const file of files) {
    const text = await readFile(path.join(dir, file), "utf8");
    samples.push(...parseSamplesFile(JSON.parse(text), file.replaceAll("\\", "/")));
  }
  return samples;
}

/** Runs the CLI and returns the exit code. Separate from process.exit so it can be tested. */
export async function runCli(args: string[], print: (text: string) => void): Promise<number> {
  const [command, ...rest] = args;
  if (command !== "check") {
    print(USAGE);
    return 2;
  }

  let values: { contracts?: string; samples?: string; "new-fields"?: boolean };
  try {
    ({ values } = parseArgs({
      args: rest,
      options: {
        contracts: { type: "string" },
        samples: { type: "string" },
        "new-fields": { type: "boolean", default: false },
      },
    }));
  } catch (err) {
    print(`${(err as Error).message}\n\n${USAGE}`);
    return 2;
  }
  if (!values.contracts || !values.samples) {
    print(USAGE);
    return 2;
  }

  try {
    const contracts = parseContractsFile(JSON.parse(await readFile(values.contracts, "utf8")));
    const samples = await loadSamples(values.samples);
    if (samples.length === 0) {
      print(`drift check: no .json samples found in ${values.samples}`);
      return 2;
    }
    const report = runCheck(contracts, samples, { reportNewFields: values["new-fields"] });
    print(formatReport(report));
    return report.passed ? 0 : 1;
  } catch (err) {
    print(`drift check: ${(err as Error).message}`);
    return 2;
  }
}

// Run when called from the command line (not when imported by tests).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await runCli(process.argv.slice(2), (text) => console.log(text));
}
