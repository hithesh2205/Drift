import { useCallback, useEffect, useReducer, useRef } from "react";
import { api, ApiError } from "./api";
import { ContractViewer } from "./components/ContractViewer";
import { EndpointTable } from "./components/EndpointTable";
import { EventFeed } from "./components/EventFeed";
import { useDriftSocket } from "./hooks/useDriftSocket";
import type { DriftEvent, DriftMessage, EndpointSummary } from "./types";

interface State {
  endpoints: EndpointSummary[];
  /** Open (unresolved) events only. */
  events: DriftEvent[];
  eventsNotice: string | null;
  selected: string | null;
}

type Action =
  | { type: "endpointsLoaded"; endpoints: EndpointSummary[] }
  | { type: "eventsLoaded"; events: DriftEvent[] }
  | { type: "eventsUnavailable"; notice: string }
  | { type: "eventChanged"; event: DriftEvent }
  | { type: "eventResolved"; fingerprint: string }
  | { type: "select"; endpointKey: string };

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case "endpointsLoaded":
      return { ...state, endpoints: action.endpoints };
    case "eventsLoaded":
      return { ...state, events: action.events, eventsNotice: null };
    case "eventsUnavailable":
      return { ...state, events: [], eventsNotice: action.notice };
    case "eventChanged": {
      // Merge by fingerprint: replace the event if we have it, add it if not.
      const others = state.events.filter((e) => e.fingerprint !== action.event.fingerprint);
      return { ...state, events: action.event.resolved ? others : [...others, action.event] };
    }
    case "eventResolved":
      return { ...state, events: state.events.filter((e) => e.fingerprint !== action.fingerprint) };
    case "select":
      return { ...state, selected: action.endpointKey };
  }
}

const initialState: State = { endpoints: [], events: [], eventsNotice: null, selected: null };

export function App() {
  const [state, dispatch] = useReducer(reducer, initialState);

  const loadEndpoints = useCallback(async () => {
    try {
      dispatch({ type: "endpointsLoaded", endpoints: await api.endpoints() });
    } catch (err) {
      console.error("loading endpoints failed", err);
    }
  }, []);

  const loadEvents = useCallback(async () => {
    try {
      dispatch({ type: "eventsLoaded", events: await api.openEvents() });
    } catch (err) {
      const notice =
        err instanceof ApiError && err.status === 503
          ? "Drift events are stored in MongoDB, which is not connected. The proxy and contracts still work."
          : `Could not load events: ${(err as Error).message}`;
      dispatch({ type: "eventsUnavailable", notice });
    }
  }, []);

  const loadEverything = useCallback(() => {
    void loadEndpoints();
    void loadEvents();
  }, [loadEndpoints, loadEvents]);

  // Endpoint stats change with every drift message. Refetch them at most
  // once a second instead of once per message.
  const endpointsTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loadEndpointsSoon = useCallback(() => {
    if (endpointsTimer.current) return;
    endpointsTimer.current = setTimeout(() => {
      endpointsTimer.current = null;
      void loadEndpoints();
    }, 1000);
  }, [loadEndpoints]);

  const onMessage = useCallback(
    (message: DriftMessage) => {
      if (message.type === "contract:stable") {
        void loadEndpoints();
        return;
      }
      dispatch({ type: "eventChanged", event: message.event });
      loadEndpointsSoon();
    },
    [loadEndpoints, loadEndpointsSoon],
  );

  const socketStatus = useDriftSocket(onMessage, loadEverything);

  // First load. Learning progress ("learning 7/20") has no WebSocket message,
  // so endpoints are also refreshed every few seconds.
  useEffect(() => {
    loadEverything();
    const timer = setInterval(() => void loadEndpoints(), 5000);
    return () => clearInterval(timer);
  }, [loadEverything, loadEndpoints]);

  async function resolve(fingerprint: string) {
    await api.resolve(fingerprint);
    dispatch({ type: "eventResolved", fingerprint });
  }

  async function relearn(endpointKey: string) {
    if (!window.confirm(`Forget what Drift learned for ${endpointKey} and learn it again?`)) return;
    await api.relearn(endpointKey);
    await loadEndpoints();
  }

  const selectedEndpoint = state.endpoints.find((e) => e.endpointKey === state.selected);

  return (
    <main>
      <header>
        <h1>Drift</h1>
        <span className="subtitle">API contract drift detector</span>
        <span className={`status ${socketStatus}`}>{socketStatus}</span>
      </header>

      <EventFeed
        events={state.events}
        notice={state.eventsNotice}
        onResolve={(fp) => void resolve(fp)}
        onSelectEndpoint={(key) => dispatch({ type: "select", endpointKey: key })}
      />

      <div className="columns">
        <EndpointTable
          endpoints={state.endpoints}
          selected={state.selected}
          onSelect={(key) => dispatch({ type: "select", endpointKey: key })}
          onRelearn={(key) => void relearn(key)}
        />
        <ContractViewer endpointKey={state.selected} version={selectedEndpoint?.updatedAt} />
      </div>
    </main>
  );
}
