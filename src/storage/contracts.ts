import { restoreSchema } from "../core/schema.js";
import type { Contract, SchemaNode } from "../core/types.js";
import type { ContractDocument } from "./models/contract.model.js";
import type { Models } from "./models/index.js";

/** Upsert a batch of contract snapshots in one round trip. */
export async function saveContracts(models: Models, contracts: Contract[]): Promise<void> {
  if (contracts.length === 0) return;
  await models.Contract.bulkWrite(
    contracts.map((contract) => ({
      replaceOne: {
        filter: { endpointKey: contract.endpointKey },
        replacement: toDocument(contract),
        upsert: true,
      },
    })),
  );
}

export async function loadContracts(models: Models): Promise<Contract[]> {
  const documents = await models.Contract.find().lean<ContractDocument[]>();
  return documents.map(fromDocument);
}

function toDocument(contract: Contract): ContractDocument {
  return {
    endpointKey: contract.endpointKey,
    state: contract.state,
    sampleCount: contract.sampleCount,
    schemaJson: JSON.stringify(contract.schema),
    source: contract.source,
    updatedAt: contract.updatedAt,
  };
}

function fromDocument(doc: ContractDocument): Contract {
  return {
    endpointKey: doc.endpointKey,
    state: doc.state,
    sampleCount: doc.sampleCount,
    schema: restoreSchema(JSON.parse(doc.schemaJson) as SchemaNode),
    source: "inferred",
    updatedAt: doc.updatedAt,
  };
}
