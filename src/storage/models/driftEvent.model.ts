import { Schema, type Connection, type InferSchemaType } from "mongoose";

const driftEventSchema = new Schema(
  {
    fingerprint: { type: String, required: true },
    endpointKey: { type: String, required: true },
    kind: { type: String, enum: ["type_changed", "field_missing", "became_nullable", "new_field"], required: true },
    severity: { type: String, enum: ["breaking", "info"], required: true },
    path: { type: String, required: true },
    expected: { type: String, required: true },
    actual: { type: String, required: true },
    firstSeenAt: { type: Date, required: true },
    lastSeenAt: { type: Date, required: true },
    occurrenceCount: { type: Number, required: true },
    resolved: { type: Boolean, required: true },
    usedByClient: { type: Boolean, required: true },
  },
  { collection: "drift_events", versionKey: false, autoIndex: false },
);

// Dedupe relies on this unique index: one document per fingerprint.
driftEventSchema.index({ fingerprint: 1 }, { unique: true });
// The dashboard feed asks for "unresolved, most recent first".
driftEventSchema.index({ resolved: 1, lastSeenAt: -1 });

export type DriftEventDocument = InferSchemaType<typeof driftEventSchema>;

export function createDriftEventModel(connection: Connection) {
  return connection.model("DriftEvent", driftEventSchema);
}
