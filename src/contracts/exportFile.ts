import { restoreSchema } from "../core/schema.js";
import type { Contract, SchemaNode } from "../core/types.js";

/**
 * The contracts file: what GET /__drift/api/contracts?export=1 returns and
 * what `drift check --contracts` reads. Commit it to your repo and CI can
 * check responses against it without a running Drift.
 */
export interface ContractsFile {
  format: "drift-contracts";
  version: 1;
  exportedAt: string;
  contracts: { endpointKey: string; sampleCount: number; schema: SchemaNode }[];
}

/** Only stable contracts are exported: one still learning isn't a promise yet. */
export function toContractsFile(contracts: Contract[], now = new Date()): ContractsFile {
  return {
    format: "drift-contracts",
    version: 1,
    exportedAt: now.toISOString(),
    contracts: contracts
      .filter((c) => c.state === "stable")
      .map((c) => ({ endpointKey: c.endpointKey, sampleCount: c.sampleCount, schema: c.schema }))
      .sort((a, b) => a.endpointKey.localeCompare(b.endpointKey)),
  };
}

/** Read a contracts file back. Throws a readable error if it isn't one. */
export function parseContractsFile(json: unknown): Map<string, SchemaNode> {
  const file = json as Partial<ContractsFile> | null;
  if (file?.format !== "drift-contracts" || file.version !== 1 || !Array.isArray(file.contracts)) {
    throw new Error('not a Drift contracts file (expected { "format": "drift-contracts", "version": 1, ... })');
  }
  const contracts = new Map<string, SchemaNode>();
  for (const entry of file.contracts) {
    if (typeof entry?.endpointKey !== "string" || typeof entry.schema !== "object" || entry.schema === null) {
      throw new Error("contracts file has an entry without an endpointKey or schema");
    }
    contracts.set(entry.endpointKey, restoreSchema(entry.schema));
  }
  return contracts;
}
