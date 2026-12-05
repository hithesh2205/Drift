# Drift

Drift is a small reverse proxy that learns what your API's JSON responses look like, then tells you when the backend quietly changes them.

Say the frontend expects `{ "id": 42, "name": "Asha", "age": 28 }`. One day the backend starts sending `age` as `"28"`, renames `name` to `fullName`, or sends `age: null`. The server doesn't crash and nothing is logged, but the UI breaks. Drift sits between the two, watches real traffic and catches this at the HTTP boundary:

```
GET /users/:id 200   type_changed   $.age   expected number, got string   used by UI
```

It's meant for APIs that have no spec: a third-party API (payments, weather, maps), a legacy backend nobody documented, or a backend you're migrating.

<!-- Demo GIF: record the docker compose demo below (e.g. with ScreenToGif) and save it as docs/demo.gif, then:
![Drift dashboard lighting up after a backend change](docs/demo.gif) -->

## Try it (one command)

You need Docker.

```
docker compose up --build
```

This starts MongoDB, a mock backend, Drift in front of it, and a small traffic generator that plays the frontend.

1. Open the dashboard at http://localhost:4000/__drift/. Within a few seconds every endpoint goes from `learning` to `stable`.
2. Break the backend on purpose:
   ```
   curl -X POST localhost:5000/__mutate -H "content-type: application/json" -d "{\"mode\":\"age_to_string\"}"
   ```
   Other modes: `rename_name`, `age_null`, `drop_field`, `new_field`. Use `none` to go back to normal.
3. The alert appears in the dashboard within a second. Drift found the field changed, and because the frontend reads `age`, the alert is marked **used by UI** and sorted to the top.

### Against a real API it has never seen

Drift needs no setup for an API it didn't write. Pointed at the public JSONPlaceholder API:

```
DRIFT_TARGET=https://jsonplaceholder.typicode.com npm start
curl localhost:4000/users/1      # ...20 calls with different ids
```

it learns this contract on its own (`GET /__drift/api/contracts/GET%20%2Fusers%2F%3Aid%20200`):

```
{
  id: number
  name: string
  username: string
  email: string
  address: {
    street: string
    suite: string
    city: string
    zipcode: string
    geo: {
      lat: string
      lng: string
    }
  }
  phone: string
  website: string
  company: {
    name: string
    catchPhrase: string
    bs: string
  }
}
```

## How it works

```mermaid
flowchart LR
    FE[Frontend] -->|request| P[Drift proxy]
    P -->|forwarded unchanged| BE[Backend]
    BE -->|response stream| P
    P -->|same bytes, streamed| FE
    P -. copy of JSON body,<br/>after the response is sent .-> Q[Analysis queue]
    Q --> C{Contract<br/>for this endpoint}
    C -->|learning| L[infer + merge]
    C -->|stable| D[compare]
    D --> E[(MongoDB<br/>events, contracts, stats)]
    D --> W[WebSocket] --> UI[Dashboard]
    FE -. fields the UI reads<br/>client SDK .-> P
```

**1. Proxy.** Every request is forwarded to the backend as-is. The response is streamed back to the client as it arrives. A passive listener copies the body chunks next to the stream (a "tee"), but only for 2xx `application/json` responses, and only up to 1 MB. Gzip, Brotli and deflate are decoded on the copy only; the client always gets the original bytes.

**2. Endpoint identity.** Each response belongs to a contract keyed by method, normalized path and status: `GET /users/42` → `GET /users/:id 200`. Numbers, UUIDs and long hex ids (like Mongo ObjectIds) become placeholders; you can add your own regex rules.

**3. Learning.** For the first 20 responses of an endpoint (configurable), Drift infers a schema from each body and merges them. The schema records, for each position in the JSON, which types were seen and how often, and how often each key was present. A key present in every sample is required; one that was sometimes missing is optional; a value that was sometimes `null` is nullable. Then the contract is frozen.

**4. Detection.** Once frozen, every response is compared against the contract:

| Kind | When | Severity |
|---|---|---|
| `type_changed` | the type at a path isn't one the contract allows (`number` → `string`) | breaking |
| `field_missing` | a required key is absent | breaking |
| `became_nullable` | `null` where the contract never saw null | breaking |
| `new_field` | a key the contract has never seen (off by default) | info |

Array elements use `[*]` in paths, so `$.users[*].age` is one finding even if 100 elements broke. If `$.user` itself changed type, its children aren't reported separately.

**5. Alerts.** Each finding gets a fingerprint (a hash of endpoint, kind, path, expected and actual). The first time a fingerprint is seen, a new event is created and pushed to the dashboard; after that only its count and last-seen time go up. The dashboard also shows how many responses per endpoint were affected ("37 of 120").

## The two parts that make it different

### Consumer-driven severity: "does my UI actually read this field?"

Most drift doesn't matter. If the backend drops a field the frontend never shows, nothing breaks. `client-sdk/trackUsage.ts` is one dependency-free file you copy into the frontend:

```ts
configureDriftUsage({ driftUrl: "http://localhost:4000" });

const user = trackUsage("/users/42", await res.json());
render(user.name, user.address.city); // Drift learns that $.name and $.address.city are used
```

It wraps the data in a JavaScript `Proxy`, records which paths are read (in the same `$.items[*].id` format Drift uses), and sends them in batches. Only paths are sent, never values. A finding is marked **used by UI** when the UI reads that path or anything under it, and those alerts sort to the top. If the UI starts reading a field after it already drifted, the existing alert is upgraded live.

### CI mode: fail the build on breaking drift

The same comparison code runs as a command:

```
curl -o drift-contracts.json "http://localhost:4000/__drift/api/contracts?export=1"
npm run build
node dist/src/cli/main.js check --contracts drift-contracts.json --samples recorded-responses/
```

Each sample file is `{ "endpoint": "GET /users/1", "status": 200, "body": { ... } }` (or a list of them). The command prints a report and exits with `0` if nothing breaks, `1` on breaking drift, and `2` on bad input, so a pipeline can record responses from staging and stop a deploy that would break the frontend.

```
drift check: 2 sample(s) against 3 contract(s)

  ok    GET /users/:id 200  user-1.json
  FAIL  GET /users/:id 200  user-2.json
          breaking field_missing   $.email  (expected string, got missing)

FAILED: 1 breaking finding(s) in 1 sample(s)
```

## Performance

Measured with autocannon on a laptop (i7-8650U, Node 24), ~2 KB JSON bodies, median of 3 runs. Full table and method: [bench/results.md](bench/results.md). Run it yourself with `npm run build && npm run bench`.

At a steady 500 requests/second:

| | p50 | p99 |
|---|---:|---:|
| Direct to backend | 1 ms | 7 ms |
| Minimal Node proxy that does nothing | 4 ms | 14 ms |
| Through Drift, every response analyzed | 3 ms | 18 ms |

Drift adds about **2 ms at p50 and 11 ms at p99** (the same p99 in two separate runs). Most of that is the cost of any proxy hop; the analysis itself adds little because it runs after the response is sent. Max-throughput numbers are in the results file, but on a laptop they swing a lot between runs, so I don't quote them.

One thing the benchmark caught: the first version opened a new backend connection for every request, which made Drift roughly 10x slower than calling the backend directly. Adding a keep-alive connection pool (and not forwarding the client's `Connection: close` header) fixed it; there's a test for it now.

## Design decisions

1. **Analysis runs off the hot path.** The copy is queued only after the response has finished sending. A slow, broken or stuck analyzer can't delay or break a response, and there's a test for each of those. If the queue fills up, jobs are dropped rather than letting memory grow.
2. **The stream is teed, not buffered.** Buffering the whole body before replying would add latency and memory per request. Listening to the same chunks that are being piped keeps the client fast, and `pipe()` still handles backpressure.
3. **Freeze after N samples, with relearn as the escape hatch.** Continuous learning would slowly "learn" the drift and stop reporting it. Freezing is simple and predictable. The downside is that if the API is already misbehaving during learning, that becomes the baseline. After an intentional change, `POST /__drift/api/contracts/:id/relearn` starts learning again.
4. **Optional and nullable are different things.** A missing key and a `null` value break a frontend in different ways, so they're tracked separately. Anything seen missing or null during learning is accepted later, which is what keeps alerts quiet on fields that were never reliable.
5. **Each status code is its own contract.** A 404 body has a different shape from a 200 body by design; that isn't drift.
6. **Alerts are deduplicated by fingerprint, and arrays use `[*]`.** A broken field in a list endpoint would otherwise produce one alert per element per response. Dedupe is a single atomic MongoDB upsert on a unique index, so two analyses racing can't create duplicates.
7. **Consumer-driven severity cuts noise.** "This changed" is often noise; "this changed and your UI reads it" is a bug. Path matching is prefix-based, so if the UI reads `$.user.name` and `$.user` turns into a string, that's flagged too.
8. **Shapes only, never bodies.** Drift stores types, counts and key names. It never stores response values or header values, and the SDK sends paths only.
9. **MongoDB is never on the request path.** Contracts live in memory. Writes happen after analysis, and counters are batched and flushed every few seconds with `bulkWrite`. If MongoDB is down, Drift keeps proxying and detecting in memory and reconnects in the background.

## Known limitations

- **Auth-dependent shapes.** If admins get extra fields, both shapes end up in one contract (as optional keys). There's no per-role keying.
- **Polymorphic endpoints.** A response that's a cat or a dog depending on a `type` field is learned as one merged shape, so some real changes inside one variant can be missed.
- **Large bodies.** Responses over the size cap (1 MB default) are proxied but not analyzed.
- **JSON only.** XML, form data, streams of JSON lines, and server-sent events pass through but aren't analyzed.
- **No HTTPS termination and no WebSocket inspection.** Put Drift behind your own TLS terminator. It can proxy *to* an HTTPS backend.
- **Strings are just strings.** A date turning into a different date format isn't detected (format detection would be the next step).

## Prior art

This is a known problem, and Drift is a small, self-hosted take on it rather than something new.

- **Optic** and **Akita** learn API behaviour from traffic and diff it over time; they're more complete products.
- **Pact** does consumer-driven contract testing, but you write the contracts as tests.
- **Prism** and **express-openapi-validator** validate traffic against an OpenAPI spec you already have.

Where Drift differs: it's tiny and self-hostable, infers contracts from live traffic with zero config, ranks drift by which fields the frontend actually reads, and reuses the same engine to fail CI builds.

## Running it without Docker

Node 20+ is required. MongoDB is optional.

```
npm install
npm --prefix dashboard-ui install
npm run build && npm run build:ui

npm run mock       # mock backend on :5000
npm start          # Drift on :4000, reads drift.config.json
npm run traffic    # fake frontend traffic through Drift
```

Without MongoDB (remove `mongoUri` from the config), everything works except the event history: contracts and endpoint stats stay in memory and are lost on restart.

### Configuration (`drift.config.json`)

| Option | Default | |
|---|---|---|
| `target` | (required) | backend base URL |
| `port` | `4000` | |
| `learningSamples` | `20` | responses learned before a contract freezes |
| `maxBodyBytes` | `1048576` | larger responses aren't analyzed |
| `sampleRate` | `1` | analyze 1 in N responses |
| `reportNewFields` | `false` | report unknown keys as `info` |
| `changeOrigin` | `true` | send the backend's host as the Host header |
| `maxQueueLength` | `1000` | analysis jobs above this are dropped |
| `pathRules` | `[]` | extra `{ "pattern", "placeholder" }` rules for path normalization |
| `mongoUri` | none | leave out to run in memory |
| `flushIntervalMs` | `3000` | how often batched writes go to MongoDB |

`DRIFT_TARGET`, `DRIFT_PORT` and `DRIFT_MONGO_URI` override the file.

### API

Everything Drift serves lives under `/__drift/` so it never collides with the proxied API.

| | |
|---|---|
| `GET /__drift/` | dashboard |
| `GET /__drift/health` | status, queue size, database state |
| `GET /__drift/api/endpoints` | endpoints with state, sample count and stats |
| `GET /__drift/api/contracts?export=1` | all stable contracts, for CI mode |
| `GET /__drift/api/contracts/:endpointKey` | one contract as readable text |
| `POST /__drift/api/contracts/:endpointKey/relearn` | start learning again |
| `GET /__drift/api/events?resolved=false` | drift events |
| `POST /__drift/api/events/:fingerprint/resolve` | mark an event resolved |
| `POST /__drift/api/usage` | field usage from the client SDK |
| `WS /__drift/ws` | `drift:new`, `drift:update`, `contract:stable` |

## Code layout and tests

```
src/core/        pure logic: infer, merge, compare, normalizePath, fingerprint (no I/O)
src/proxy/       the hot path: streaming proxy and body copy
src/analysis/    queue, decompression, one analysis job
src/contracts/   in-memory contracts and field usage, export file format
src/storage/     MongoDB: models, dedupe, batched writes
src/api/         REST routes, WebSocket broadcaster, dashboard serving
src/cli/         drift check
client-sdk/      trackUsage.ts, copied into a frontend
dashboard-ui/    React + Vite dashboard
mock-backend/    demo backend with switchable mutations, traffic generator
bench/           autocannon benchmark
test/            mirrors src/, plus integration tests
```

```
npm test           # 229 tests, uses an in-memory MongoDB (no install needed)
npm run typecheck
```

The tests that matter most:

- **Property tests.** `merge` is commutative and associative, and any sample used for learning produces zero findings against the learned contract. These use a small seeded random JSON generator, 300 cases each, so a failure can be replayed exactly.
- **Byte-identical proxying.** Status, raw headers and body bytes are the same with and without Drift, including gzip, chunked, binary, HEAD, POST bodies and repeated `Set-Cookie` headers.
- **Failure cases.** Analyzer throws, analyzer hangs, backend down (502), backend dies mid-body, MongoDB unreachable or dying mid-run.
- **End to end.** Mock backend, Drift, in-memory MongoDB and a WebSocket client run the whole demo for every mutation mode.
