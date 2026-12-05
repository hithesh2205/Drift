import type http from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import type { Contract, DriftEvent } from "../core/types.js";

/** Everything the dashboard can receive over the WebSocket. */
export type DriftMessage =
  | { type: "drift:new"; event: DriftEvent }
  | { type: "drift:update"; event: DriftEvent }
  | { type: "contract:stable"; endpointKey: string; sampleCount: number };

interface PendingUpdate {
  event: DriftEvent;
  timer: NodeJS.Timeout;
}

/**
 * Pushes live drift alerts to every connected dashboard.
 *
 * A broken endpoint under load can produce hundreds of updates per second for
 * the same problem. The dashboard only needs the latest count, so updates are
 * throttled per fingerprint: at most one per second. If more arrive inside
 * that second, the newest one is sent when the second is over, so the
 * dashboard always ends up with the final count.
 */
export class Broadcaster {
  private readonly wss = new WebSocketServer({ noServer: true });
  private readonly lastUpdateAt = new Map<string, number>();
  private readonly pendingUpdates = new Map<string, PendingUpdate>();

  constructor(
    private readonly path = "/__drift/ws",
    private readonly throttleMs = 1000,
  ) {}

  /** Listen for WebSocket upgrade requests on an HTTP server. */
  attach(server: http.Server): void {
    server.on("upgrade", (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
      const pathname = new URL(req.url ?? "/", "http://drift").pathname;
      if (pathname !== this.path) {
        // Drift doesn't proxy the backend's own WebSockets (see README: limitations).
        socket.destroy();
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (client) => this.wss.emit("connection", client, req));
    });
  }

  get clientCount(): number {
    return this.wss.clients.size;
  }

  newEvent(event: DriftEvent): void {
    this.lastUpdateAt.set(event.fingerprint, Date.now());
    this.send({ type: "drift:new", event });
  }

  updatedEvent(event: DriftEvent): void {
    const pending = this.pendingUpdates.get(event.fingerprint);
    if (pending) {
      pending.event = event; // a send is already scheduled; just make it send the newest
      return;
    }

    const wait = (this.lastUpdateAt.get(event.fingerprint) ?? 0) + this.throttleMs - Date.now();
    if (wait <= 0) {
      this.sendUpdate(event);
      return;
    }

    const timer = setTimeout(() => {
      const latest = this.pendingUpdates.get(event.fingerprint);
      this.pendingUpdates.delete(event.fingerprint);
      if (latest) this.sendUpdate(latest.event);
    }, wait);
    timer.unref();
    this.pendingUpdates.set(event.fingerprint, { event, timer });
  }

  contractStable(contract: Contract): void {
    this.send({ type: "contract:stable", endpointKey: contract.endpointKey, sampleCount: contract.sampleCount });
  }

  close(): Promise<void> {
    for (const { timer } of this.pendingUpdates.values()) clearTimeout(timer);
    this.pendingUpdates.clear();
    for (const client of this.wss.clients) client.terminate();
    return new Promise((resolve) => this.wss.close(() => resolve()));
  }

  private sendUpdate(event: DriftEvent): void {
    this.lastUpdateAt.set(event.fingerprint, Date.now());
    this.send({ type: "drift:update", event });
  }

  private send(message: DriftMessage): void {
    const data = JSON.stringify(message);
    for (const client of this.wss.clients) {
      if (client.readyState === WebSocket.OPEN) client.send(data);
    }
  }
}
