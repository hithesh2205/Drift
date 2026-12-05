import { fingerprint } from "../core/fingerprint.js";
import type { DriftEvent, DriftFinding } from "../core/types.js";
import type { DriftEventDocument } from "./models/driftEvent.model.js";
import type { Models } from "./models/index.js";

export interface RecordedEvent {
  event: DriftEvent;
  /** True the first time this fingerprint was ever seen (-> "drift:new" alert). */
  isNew: boolean;
}

/**
 * Save one finding, deduplicated by fingerprint, in a single atomic operation:
 * - first time: insert a new event with occurrenceCount 1
 * - after that: bump occurrenceCount and lastSeenAt
 *
 * Doing this as one upsert (instead of "find, then insert or update") means
 * there is no window where two writes could both decide to insert.
 */
export async function recordFinding(
  models: Models,
  endpointKey: string,
  finding: DriftFinding,
  usedByClient = false,
  now = new Date(),
): Promise<RecordedEvent> {
  const result = await models.DriftEvent.findOneAndUpdate(
    { fingerprint: fingerprint(endpointKey, finding) },
    {
      $inc: { occurrenceCount: 1 },
      // A resolved problem that shows up again is reopened.
      // usedByClient is re-checked every time, since the UI's usage is learned over time.
      $set: { lastSeenAt: now, resolved: false, usedByClient },
      $setOnInsert: { endpointKey, ...finding, firstSeenAt: now },
    },
    { upsert: true, returnDocument: "after", includeResultMetadata: true, lean: true },
  );

  const doc = result.value as DriftEventDocument | null;
  if (!doc) throw new Error("upsert returned no document");
  // updatedExisting is false when the upsert inserted a new document.
  return { event: toDriftEvent(doc), isNew: !result.lastErrorObject?.updatedExisting };
}

/** Events for the dashboard feed, most recently seen first. */
export async function listEvents(models: Models, filter: { resolved?: boolean } = {}, limit = 200): Promise<DriftEvent[]> {
  const query = filter.resolved === undefined ? {} : { resolved: filter.resolved };
  const docs = await models.DriftEvent.find(query).sort({ lastSeenAt: -1 }).limit(limit).lean<DriftEventDocument[]>();
  return docs.map(toDriftEvent);
}

/**
 * New usage reports can make existing events matter: if the UI turns out to
 * read a field that already drifted, flag that event now instead of waiting
 * for the next occurrence. Returns the events that changed (for live updates).
 */
export async function markEventsUsed(
  models: Models,
  endpointKey: string,
  isUsed: (path: string) => boolean,
): Promise<DriftEvent[]> {
  const candidates = await models.DriftEvent.find({ endpointKey, usedByClient: false, resolved: false }).lean<DriftEventDocument[]>();
  const nowUsed = candidates.filter((doc) => isUsed(doc.path));
  if (nowUsed.length === 0) return [];

  await models.DriftEvent.updateMany(
    { fingerprint: { $in: nowUsed.map((doc) => doc.fingerprint) } },
    { $set: { usedByClient: true } },
  );
  return nowUsed.map((doc) => toDriftEvent({ ...doc, usedByClient: true }));
}

/** Mark an event resolved. Returns false if no event has that fingerprint. */
export async function resolveEvent(models: Models, eventFingerprint: string): Promise<boolean> {
  const result = await models.DriftEvent.updateOne({ fingerprint: eventFingerprint }, { $set: { resolved: true } });
  return result.matchedCount > 0;
}

function toDriftEvent(doc: DriftEventDocument): DriftEvent {
  return {
    fingerprint: doc.fingerprint,
    endpointKey: doc.endpointKey,
    kind: doc.kind,
    severity: doc.severity,
    path: doc.path,
    expected: doc.expected,
    actual: doc.actual,
    firstSeenAt: doc.firstSeenAt,
    lastSeenAt: doc.lastSeenAt,
    occurrenceCount: doc.occurrenceCount,
    resolved: doc.resolved,
    usedByClient: doc.usedByClient,
  };
}
