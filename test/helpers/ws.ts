import WebSocket from "ws";
import type { DriftMessage } from "../../src/api/ws.js";

/** A test WebSocket client that records every message it receives. */
export class TestSocket {
  readonly messages: DriftMessage[] = [];
  private readonly socket: WebSocket;

  private constructor(url: string) {
    this.socket = new WebSocket(url);
    this.socket.on("message", (data) => this.messages.push(JSON.parse(String(data)) as DriftMessage));
  }

  static async connect(port: number, path = "/__drift/ws"): Promise<TestSocket> {
    const client = new TestSocket(`ws://127.0.0.1:${port}${path}`);
    await new Promise<void>((resolve, reject) => {
      client.socket.once("open", () => resolve());
      client.socket.once("error", reject);
    });
    return client;
  }

  /** Resolve with the first message (already received or future) that matches. */
  async waitFor(match: (m: DriftMessage) => boolean, timeoutMs = 2000): Promise<DriftMessage> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = this.messages.find(match);
      if (found) return found;
      if (Date.now() > deadline) throw new Error(`no matching message; got ${JSON.stringify(this.messages.map((m) => m.type))}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  close(): void {
    this.socket.close();
  }
}
