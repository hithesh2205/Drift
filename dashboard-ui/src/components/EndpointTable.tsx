import type { EndpointSummary } from "../types";

interface Props {
  endpoints: EndpointSummary[];
  selected: string | null;
  onSelect: (endpointKey: string) => void;
  onRelearn: (endpointKey: string) => void;
}

function percentAffected(e: EndpointSummary): string {
  if (e.totalResponses === 0) return "–";
  return `${Math.round((e.affectedResponses / e.totalResponses) * 100)}%`;
}

export function EndpointTable({ endpoints, selected, onSelect, onRelearn }: Props) {
  return (
    <section className="panel">
      <h2>Endpoints</h2>
      {endpoints.length === 0 ? (
        <p className="empty">No JSON traffic seen yet. Send some requests through Drift.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Endpoint</th>
              <th>Contract</th>
              <th>Affected</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {endpoints.map((e) => (
              <tr key={e.endpointKey} className={e.endpointKey === selected ? "selected" : undefined}>
                <td>
                  <button className="link" onClick={() => onSelect(e.endpointKey)}>
                    {e.endpointKey}
                  </button>
                </td>
                <td>
                  {e.state === "stable" ? (
                    <span className="badge stable">stable</span>
                  ) : (
                    <span className="badge learning">
                      learning {e.sampleCount}/{e.learningSamples}
                    </span>
                  )}
                </td>
                <td title={`${e.affectedResponses} of ${e.totalResponses} checked responses`}>
                  {percentAffected(e)}
                  {e.totalResponses > 0 && (
                    <span className="muted">
                      {" "}
                      ({e.affectedResponses}/{e.totalResponses})
                    </span>
                  )}
                </td>
                <td>
                  {e.state === "stable" && <button onClick={() => onRelearn(e.endpointKey)}>Relearn</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
