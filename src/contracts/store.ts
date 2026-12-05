import { compare, type CompareOptions } from "../core/compare.js";
import { infer } from "../core/infer.js";
import { emptyNode, merge } from "../core/merge.js";
import type { Contract, DriftFinding } from "../core/types.js";

export type ObserveResult =
  | { status: "learning"; contract: Contract }
  /** This sample completed learning; the contract is now frozen. */
  | { status: "stabilized"; contract: Contract }
  | { status: "compared"; contract: Contract; findings: DriftFinding[] };

export interface ContractStoreOptions {
  learningSamples: number;
  compare: CompareOptions;
}

/**
 * In-memory registry of contracts, one per endpoint key.
 * This is all the proxy's analysis ever reads, so it never waits on a database.
 * Contracts are replaced, never mutated, so a reference handed to persistence
 * (Phase 3) is a stable snapshot.
 */
export class ContractStore {
  private readonly contracts = new Map<string, Contract>();

  constructor(private readonly options: ContractStoreOptions) {}

  /** Feed one response body: learn from it, or compare it if the contract is stable. */
  observe(endpointKey: string, sample: unknown, now = new Date()): ObserveResult {
    const existing = this.contracts.get(endpointKey);

    if (existing?.state === "stable") {
      // Stable contracts are compared, not merged: drift must not be learned as normal.
      return { status: "compared", contract: existing, findings: compare(existing.schema, sample, this.options.compare) };
    }

    const sampleCount = (existing?.sampleCount ?? 0) + 1;
    const contract: Contract = {
      endpointKey,
      state: sampleCount >= this.options.learningSamples ? "stable" : "learning",
      sampleCount,
      schema: merge(existing?.schema ?? emptyNode(), infer(sample)),
      source: "inferred",
      updatedAt: now,
    };
    this.contracts.set(endpointKey, contract);
    return { status: contract.state === "stable" ? "stabilized" : "learning", contract };
  }

  /**
   * Throw away what was learned and start learning again, e.g. after an
   * intentional API change. Returns false if the endpoint is unknown.
   */
  relearn(endpointKey: string, now = new Date()): boolean {
    if (!this.contracts.has(endpointKey)) return false;
    this.contracts.set(endpointKey, {
      endpointKey,
      state: "learning",
      sampleCount: 0,
      schema: emptyNode(),
      source: "inferred",
      updatedAt: now,
    });
    return true;
  }

  get(endpointKey: string): Contract | undefined {
    return this.contracts.get(endpointKey);
  }

  list(): Contract[] {
    return [...this.contracts.values()];
  }

  /**
   * Add contracts loaded from MongoDB. Usually this happens at startup with an
   * empty store, but if the database came up late we may already have learned
   * something: a contract that is already stable in memory is kept.
   */
  load(contracts: Iterable<Contract>): void {
    for (const contract of contracts) {
      if (this.contracts.get(contract.endpointKey)?.state === "stable") continue;
      this.contracts.set(contract.endpointKey, contract);
    }
  }

  get size(): number {
    return this.contracts.size;
  }
}
