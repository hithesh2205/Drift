import http from "node:http";

/**
 * A deliberately minimal backend for the benchmark: plain node:http, a fixed
 * ~2 KB JSON body, no framework. Anything slow here would hide Drift's cost.
 *
 *   GET  /users      the JSON list (analyzed by Drift)
 *   GET  /users.txt  the same bytes as text/plain (Drift only proxies it)
 *   POST /drift      from now on, "age" is a string in every user (drift on every response)
 */

const users = Array.from({ length: 10 }, (_, i) => ({
  id: i + 1,
  name: `user${i + 1}`,
  email: `user${i + 1}@example.com`,
  age: 20 + i,
  address: { city: "Pune", zip: "411001" },
  tags: ["beta", "mobile"],
}));

const normalBody = JSON.stringify(users);
const driftedBody = JSON.stringify(users.map((u) => ({ ...u, age: String(u.age) })));
let drifting = false;

http
  .createServer((req, res) => {
    if (req.method === "POST" && req.url === "/drift") {
      drifting = true;
      res.end("ok");
      return;
    }
    const body = drifting ? driftedBody : normalBody;
    const contentType = req.url === "/users.txt" ? "text/plain" : "application/json";
    res.writeHead(200, { "Content-Type": contentType, "Content-Length": Buffer.byteLength(body) });
    res.end(body);
  })
  .listen(Number(process.env.PORT ?? 5100));
