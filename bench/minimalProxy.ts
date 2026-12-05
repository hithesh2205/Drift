import http from "node:http";

/**
 * Benchmark baseline: about the smallest streaming reverse proxy you can write
 * with node:http (keep-alive to the backend, no copying, no analysis, no Express).
 *
 * Comparing Drift to this separates "the cost of any proxy hop in Node" from
 * "the cost of what Drift does on top".
 */

const target = { host: "127.0.0.1", port: Number(process.env.TARGET_PORT ?? 5100) };
const agent = new http.Agent({ keepAlive: true, maxSockets: 256 });
const HOP_BY_HOP = /^(connection|keep-alive|transfer-encoding)$/i;

http
  .createServer((req, res) => {
    const upstream = http.request({ ...target, method: req.method, path: req.url, headers: req.headers, agent }, (backendRes) => {
      const headers: string[] = [];
      for (let i = 0; i < backendRes.rawHeaders.length; i += 2) {
        if (!HOP_BY_HOP.test(backendRes.rawHeaders[i]!)) headers.push(backendRes.rawHeaders[i]!, backendRes.rawHeaders[i + 1]!);
      }
      res.writeHead(backendRes.statusCode ?? 502, headers);
      backendRes.pipe(res);
    });
    upstream.on("error", () => {
      res.writeHead(502);
      res.end();
    });
    req.pipe(upstream);
  })
  .listen(Number(process.env.PORT ?? 4200));
