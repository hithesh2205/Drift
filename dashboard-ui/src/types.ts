// Shapes returned by Drift's API. These mirror the server types in src/;
// they are copied rather than shared to keep the dashboard a standalone app.

export interface DriftEvent {
  fingerprint: string;
  endpointKey: string;
  kind: "type_changed" | "field_missing" | "became_nullable" | "new_field";
  severity: "breaking" | "info";
  path: string;
  expected: string;
  actual: string;
  firstSeenAt: string;
  lastSeenAt: string;
  occurrenceCount: number;
  resolved: boolean;
  usedByClient: boolean;
}

export interface EndpointSummary {
  endpointKey: string;
  state: "learning" | "stable";
  sampleCount: number;
  learningSamples: number;
  totalResponses: number;
  affectedResponses: number;
  updatedAt: string;
}

export interface ContractView {
  endpointKey: string;
  state: "learning" | "stable";
  sampleCount: number;
  updatedAt: string;
  /** TypeScript-like text rendered by the server */
  shape: string;
}

export type DriftMessage =
  | { type: "drift:new"; event: DriftEvent }
  | { type: "drift:update"; event: DriftEvent }
  | { type: "contract:stable"; endpointKey: string; sampleCount: number };
