import { Schema, type Connection } from "mongoose";

const endpointStatSchema = new Schema(
  {
    endpointKey: { type: String, required: true },
    /** Responses checked against the stable contract. */
    totalResponses: { type: Number, required: true, default: 0 },
    /** Of those, how many had at least one breaking finding. */
    affectedResponses: { type: Number, required: true, default: 0 },
  },
  { collection: "endpoint_stats", versionKey: false, autoIndex: false },
);

endpointStatSchema.index({ endpointKey: 1 }, { unique: true });

export function createEndpointStatModel(connection: Connection) {
  return connection.model("EndpointStat", endpointStatSchema);
}
