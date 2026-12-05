import http from "node:http";
import https from "node:https";
import type { Socket } from "node:net";
import httpProxy from "http-proxy";
import type { AnalysisJob } from "../analysis/analyze.js";
import type { Logger } from "../logger.js";
import { BodyTee, shouldCollect, stripHopByHop } from "./tee.js";

export interface ProxyOptions {
  target: string;
  changeOrigin: boolean;
  maxBodyBytes: number;
  sampleRate: number;
  logger: Logger;
  /**
   * Called after the client response has finished, with a copy of the body.
   * Must be cheap (it just enqueues); the real work happens later.
   */
  onResponseCopied: (job: AnalysisJob) => void;
}

export interface ProxyHandler {
  (req: http.IncomingMessage, res: http.ServerResponse): void;
  /** Closes pooled backend connections (for shutdown). */
  close(): void;
}

/**
 * The hot path. Forwards each request to the backend and streams the response
 * back as it arrives, while a passive listener copies the body for analysis.
 */
export function createProxyHandler(options: ProxyOptions): ProxyHandler {
  const { logger } = options;

  // Reuse connections to the backend. Without an agent, http-proxy opens a new
  // TCP connection for every request and sends "Connection: close"; under load
  // that made Drift ~10x slower than calling the backend directly (see bench/).
  const agentOptions = { keepAlive: true, maxSockets: 256 };
  const agent = options.target.startsWith("https:") ? new https.Agent(agentOptions) : new http.Agent(agentOptions);

  // selfHandleResponse: http-proxy hands us the backend response instead of
  // piping it itself, which is what lets us observe the stream.
  const proxy = httpProxy.createProxyServer({
    target: options.target,
    changeOrigin: options.changeOrigin,
    selfHandleResponse: true,
    xfwd: false,
    agent,
  });

  // The client's "Connection: close" (or keep-alive settings) describes the
  // client<->Drift connection, not Drift<->backend. Forwarding it would make the
  // backend close our pooled connection after every request.
  proxy.on("proxyReq", (proxyReq, req) => {
    for (const name of connectionHeaderNames(req.headers.connection)) proxyReq.removeHeader(name);
    proxyReq.removeHeader("connection");
    proxyReq.removeHeader("keep-alive");
  });

  // Counts eligible responses so sampleRate N analyzes every Nth one.
  let eligibleCount = 0;

  proxy.on("proxyRes", (proxyRes, req, res) => {
    const statusCode = proxyRes.statusCode ?? 502;
    res.writeHead(statusCode, proxyRes.statusMessage, stripHopByHop(proxyRes.rawHeaders));

    let tee: BodyTee | null = null;
    if (shouldCollect(statusCode, proxyRes.headers["content-type"])) {
      eligibleCount++;
      if (eligibleCount % options.sampleRate === 0) tee = new BodyTee(options.maxBodyBytes);
    }

    // A 'data' listener next to pipe() sees the same chunks pipe() forwards.
    // pipe() still owns flow control (backpressure), so a slow client slows the
    // backend read instead of making Drift buffer the whole body.
    if (tee) proxyRes.on("data", (chunk: Buffer) => tee.push(chunk));
    proxyRes.pipe(res);

    // Backend died mid-body: we can't fix the response, so cut it off rather than
    // let the client think a truncated body is complete.
    proxyRes.on("error", (err) => {
      logger.warn(`backend stream error on ${req.method} ${req.url}: ${err.message}`);
      res.destroy(err);
    });
    // Client went away: stop reading from the backend too.
    res.on("close", () => {
      if (!res.writableFinished) proxyRes.destroy();
    });

    if (tee) {
      // 'finish' = the whole response was handed to the OS for the client.
      // Only then do we queue analysis, so it can't delay the response.
      res.on("finish", () => {
        const body = tee.body();
        if (body === null) return; // over the size cap
        options.onResponseCopied({
          method: req.method ?? "GET",
          url: req.url ?? "/",
          statusCode,
          contentEncoding: proxyRes.headers["content-encoding"],
          body,
        });
      });
    }
  });

  proxy.on("error", (err, req, res) => {
    logger.warn(`backend unreachable for ${req.method} ${req.url}: ${err.message}`);
    respondBadGateway(res);
  });

  const handler = (req: http.IncomingMessage, res: http.ServerResponse) => proxy.web(req, res);
  return Object.assign(handler, { close: () => agent.destroy() });
}

/** Headers listed in a Connection header are hop-by-hop too (e.g. "Connection: close, X-Foo"). */
function connectionHeaderNames(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(",")
    .map((name) => name.trim().toLowerCase())
    .filter((name) => name !== "" && name !== "close" && name !== "keep-alive");
}

function respondBadGateway(res: http.ServerResponse | Socket): void {
  if (!(res instanceof http.ServerResponse)) {
    res.destroy();
    return;
  }
  if (res.headersSent) {
    // Already streaming a body: the only honest option is to abort it.
    res.destroy();
    return;
  }
  res.writeHead(502, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: "Bad Gateway", message: "Drift could not reach the backend" }));
}
