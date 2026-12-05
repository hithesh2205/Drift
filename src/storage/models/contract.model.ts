import { Schema, type Connection, type InferSchemaType } from "mongoose";

const contractSchema = new Schema(
  {
    endpointKey: { type: String, required: true },
    state: { type: String, enum: ["learning", "stable"], required: true },
    sampleCount: { type: Number, required: true },
    // The learned shape is stored as a JSON string, not a nested document:
    //  - real APIs have keys MongoDB dislikes as field names ("$ref", "a.b", "__proto__")
    //  - MongoDB allows 100 levels of nesting, and our schema tree is ~3 levels per JSON level
    // We never query inside a schema, so a string costs us nothing.
    // (Also, "schema" itself is a reserved path name in Mongoose.)
    schemaJson: { type: String, required: true },
    source: { type: String, required: true },
    updatedAt: { type: Date, required: true },
  },
  { collection: "contracts", versionKey: false, autoIndex: false },
);

contractSchema.index({ endpointKey: 1 }, { unique: true });

export type ContractDocument = InferSchemaType<typeof contractSchema>;

export function createContractModel(connection: Connection) {
  return connection.model("Contract", contractSchema);
}
