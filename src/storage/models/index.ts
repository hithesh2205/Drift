import type { Connection } from "mongoose";
import { createContractModel } from "./contract.model.js";
import { createDriftEventModel } from "./driftEvent.model.js";
import { createEndpointStatModel } from "./endpointStat.model.js";
import { createFieldUsageModel } from "./fieldUsage.model.js";

/**
 * Models are bound to one connection (not the global mongoose instance), so
 * tests can run several Drift instances against different databases.
 */
export function createModels(connection: Connection) {
  return {
    Contract: createContractModel(connection),
    DriftEvent: createDriftEventModel(connection),
    EndpointStat: createEndpointStatModel(connection),
    FieldUsage: createFieldUsageModel(connection),
  };
}

export type Models = ReturnType<typeof createModels>;

/**
 * Indexes are created explicitly at startup (autoIndex is off), so we know
 * they exist before the first write instead of being built in the background.
 */
export async function createIndexes(models: Models): Promise<void> {
  await models.Contract.createIndexes();
  await models.DriftEvent.createIndexes();
  await models.EndpointStat.createIndexes();
  await models.FieldUsage.createIndexes();
}
