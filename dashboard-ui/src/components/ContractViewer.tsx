import { useEffect, useState } from "react";
import { api } from "../api";
import type { ContractView } from "../types";

interface Props {
  endpointKey: string | null;
  /** Changes when the contract changes, so we know to fetch it again. */
  version: string | undefined;
}

export function ContractViewer({ endpointKey, version }: Props) {
  const [contract, setContract] = useState<ContractView | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!endpointKey) return;
    let cancelled = false; // ignore a slow response for a previously selected endpoint
    api
      .contract(endpointKey)
      .then((c) => {
        if (!cancelled) {
          setContract(c);
          setError(null);
        }
      })
      .catch((err: Error) => !cancelled && setError(err.message));
    return () => {
      cancelled = true;
    };
  }, [endpointKey, version]);

  return (
    <section className="panel">
      <h2>Contract</h2>
      {!endpointKey && <p className="empty">Pick an endpoint to see the response shape Drift learned.</p>}
      {endpointKey && error && <p className="notice">{error}</p>}
      {endpointKey && contract && !error && (
        <>
          <p>
            <strong>{contract.endpointKey}</strong>{" "}
            <span className="muted">
              {contract.state}, learned from {contract.sampleCount} responses
            </span>
          </p>
          <pre className="shape">{contract.shape}</pre>
          <p className="muted">
            <code>?</code> = sometimes missing, <code>| null</code> = sometimes null
          </p>
        </>
      )}
    </section>
  );
}
