import type { ContractView, DriftEvent, EndpointSummary } from "./types";

const BASE = "/__drift/api";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(BASE + path, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, (body as { error?: string }).error ?? res.statusText);
  return body as T;
}

// Endpoint keys contain spaces and slashes ("GET /users/:id 200"), so they are URL-encoded.
const id = (endpointKey: string) => encodeURIComponent(endpointKey);

export const api = {
  endpoints: () => request<EndpointSummary[]>("/endpoints"),
  openEvents: () => request<DriftEvent[]>("/events?resolved=false"),
  contract: (endpointKey: string) => request<ContractView>(`/contracts/${id(endpointKey)}`),
  relearn: (endpointKey: string) => request(`/contracts/${id(endpointKey)}/relearn`, { method: "POST" }),
  resolve: (fingerprint: string) => request(`/events/${fingerprint}/resolve`, { method: "POST" }),
};
