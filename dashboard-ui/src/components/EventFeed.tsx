import { kindLabel, timeAgo } from "../format";
import type { DriftEvent } from "../types";

interface Props {
  events: DriftEvent[];
  /** Set when events can't be loaded (e.g. MongoDB is down). */
  notice: string | null;
  onResolve: (fingerprint: string) => void;
  onSelectEndpoint: (endpointKey: string) => void;
}

/**
 * Most important first:
 *   1. breaking + a field the UI reads   (this is breaking your app)
 *   2. other breaking changes            (would break a client that reads it)
 *   3. info (new fields)
 * then the most recently seen.
 */
function rank(e: DriftEvent): number {
  if (e.severity !== "breaking") return 2;
  return e.usedByClient ? 0 : 1;
}

function byImportance(a: DriftEvent, b: DriftEvent): number {
  return rank(a) - rank(b) || b.lastSeenAt.localeCompare(a.lastSeenAt);
}

export function EventFeed({ events, notice, onResolve, onSelectEndpoint }: Props) {
  const sorted = [...events].sort(byImportance);

  return (
    <section className="panel">
      <h2>Drift events {events.length > 0 && <span className="count">{events.length}</span>}</h2>

      {notice && <p className="notice">{notice}</p>}
      {!notice && sorted.length === 0 && <p className="empty">No open drift. Responses match their contracts.</p>}

      {sorted.length > 0 && (
        <table>
          <thead>
            <tr>
              <th>Problem</th>
              <th>Endpoint</th>
              <th>Path</th>
              <th>Expected → actual</th>
              <th>Seen</th>
              <th>Last seen</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {sorted.map((event) => (
              <tr key={event.fingerprint}>
                <td>
                  <span className={`badge ${event.severity}`}>{kindLabel(event.kind)}</span>
                  {event.usedByClient && (
                    <span className="badge used" title="The frontend reads this field (reported by trackUsage)">
                      used by UI
                    </span>
                  )}
                </td>
                <td>
                  <button className="link" onClick={() => onSelectEndpoint(event.endpointKey)}>
                    {event.endpointKey}
                  </button>
                </td>
                <td>
                  <code>{event.path}</code>
                </td>
                <td>
                  <code>{event.expected}</code> → <code>{event.actual}</code>
                </td>
                <td>{event.occurrenceCount}×</td>
                <td>{timeAgo(event.lastSeenAt)}</td>
                <td>
                  <button onClick={() => onResolve(event.fingerprint)}>Resolve</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
