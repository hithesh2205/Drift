import { Schema, type Connection } from "mongoose";

const fieldUsageSchema = new Schema(
  {
    endpointKey: { type: String, required: true },
    /** A JSON path the frontend read, e.g. "$.user.age" */
    path: { type: String, required: true },
    /** How many usage reports included this path. */
    readCount: { type: Number, required: true, default: 0 },
    lastReadAt: { type: Date, required: true },
  },
  { collection: "field_usage", versionKey: false, autoIndex: false },
);

fieldUsageSchema.index({ endpointKey: 1, path: 1 }, { unique: true });

export function createFieldUsageModel(connection: Connection) {
  return connection.model("FieldUsage", fieldUsageSchema);
}
