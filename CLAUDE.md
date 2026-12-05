# Drift: API Contract Drift Detector

Claude Code reads this file automatically at the start of every session.

## 1. What this project is

**Drift** is a small Express reverse proxy that sits between a frontend and a real backend. It forwards every request untouched, reads a *copy* of each JSON response, compares it to a "contract" (what the response is expected to look like), and reports **API contract drift** when reality deviates.

```
Frontend -> Drift proxy -> Real backend
                |
        inspects each JSON response (off the hot path)
                |
        compares to contract (inferred from traffic)
                |
        stores drift events + pushes live alerts to a dashboard
```

**Example of drift:** the frontend expects `{ "id": 42, "name": "Asha", "age": 28 }`. Then the backend silently changes `age` to `"28"`, renames `name` to `fullName`, or starts returning `age: null`. Nothing crashes on the server, but the frontend breaks quietly. Drift catches this at the HTTP boundary.

**Target users:** a small team consuming an undocumented or third-party API (payments, weather, maps), a team with a legacy backend that has no spec, or someone testing a backend migration. Teams that already have OpenAPI specs and contract tests mostly solve this problem; Drift is for the cases where they don't.

## 2. Why this project exists (context for decisions)

This is a **portfolio project for campus placements**. The goal is a project that:

- is explainable in 30 seconds and demoable in 2 minutes,
- gives interviewers many things to ask about (streaming, middleware, an algorithm, WebSockets, tradeoffs),
- is small enough to finish in about 6-8 weeks.

So: **depth in a few places beats breadth everywhere.** Correctness of the inference and detection logic, clean code, tests, and a good README matter more than extra features or a fancy UI. Do not add scope beyond this spec without asking.

**Honest positioning:** this is a lightweight, self-hostable take on a known problem. Prior art includes Optic, Akita, Pact, Prism, and express-openapi-validator. The README must include a short "Prior art" section saying so and explaining how Drift differs:

- tiny, self-hostable, zero-config inference from live traffic,
- **consumer-driven severity**: drift is ranked by whether it touches fields the frontend actually reads (section 5.10),
- **CI mode**: the same engine can fail a build on breaking drift (section 5.11).

## 3. Tech stack (fixed unless I say otherwise)

- **Language:** TypeScript (strict mode), Node 20+
- **Server:** Express
- **Proxying:** `http-proxy` with `selfHandleResponse: true` so we control the response stream and can tee it (alternative: hand-rolled with Node `http`; ask before switching)
- **WebSocket:** `ws`
- **Storage:** MongoDB via `mongoose`. MongoDB is never required for proxying (section 5.7).
- **Tests:** Vitest (for DB-touching tests, use `mongodb-memory-server`). Property-style tests use a small seeded random generator written in the repo, not an extra library.
- **Benchmarking:** `autocannon`
- **Dashboard:** React + Vite (TypeScript), kept deliberately small: plain CSS, `useState`/`useEffect`/`useReducer`, a native `WebSocket` hook. No Redux, no component library, no routing library. Built output is served by Express under `/__drift/`.
- **Stack note:** this is a MERN project (MongoDB, Express, React, Node) with TypeScript on top.
- **Packaging:** Dockerfile + `docker-compose.yml` that runs Drift + MongoDB + the mock backend with one command (`docker compose up`)

## 4. Repository layout

```
drift/
  CLAUDE.md
  README.md
  package.json
  tsconfig.json                # strict TS for src + test (typecheck)
  tsconfig.build.json          # emits src/ to dist/
  vitest.config.ts
  Dockerfile
  docker-compose.yml
  drift.config.json            # example config
  src/
    index.ts                   # entry: load config, start, graceful shutdown on signals
    drift.ts                   # wires everything together (createDrift: start/stop)
    config.ts                  # config loading + validation + defaults
    logger.ts                  # tiny logger interface (console / silent for tests)
    core/                      # pure logic, no I/O
      types.ts                 # SchemaNode, Contract, DriftFinding, DriftEvent types
      schema.ts                # small helpers: typeOf, allowed types, required/nullable checks
      infer.ts                 # sample JSON -> schema node
      merge.ts                 # merges schema nodes (learning)
      compare.ts               # observed sample vs contract -> drift findings
      normalizePath.ts         # /users/42 -> /users/:id, endpoint keys
      fingerprint.ts           # stable id for a finding (dedupe)
      describe.ts              # schema -> readable TypeScript-like text
      usage.ts                 # isPathUsed: does a finding touch a field the UI reads?
    proxy/
      proxy.ts                 # http-proxy setup, streams responses, hands copies to analysis
      tee.ts                   # body copy with size cap, which responses to copy, hop-by-hop headers
    analysis/
      queue.ts                 # async analysis queue (keeps hot path fast)
      decode.ts                # gzip/br/deflate for the analysis copy only
      analyze.ts               # one job: decode -> parse -> endpoint key -> contract store
    contracts/
      store.ts                 # in-memory contract registry, per endpoint
      usage.ts                 # in-memory set of paths the frontend reads, per endpoint
      exportFile.ts            # contracts file format (export endpoint + drift check)
    storage/                   # everything MongoDB
      db.ts                    # connection, retries, memory-only fallback
      models/                  # one file per collection + index.ts
      contracts.ts             # save/load contract snapshots
      events.ts                # drift event upsert (dedupe) + resolve
      stats.ts                 # batched endpoint stats
      usage.ts                 # batched field usage
      persistence.ts           # write-behind: what is written when
    api/
      server.ts                # routes under /__drift (health, api)
      usage.ts                 # POST /__drift/api/usage (CORS, validation)
      dashboard.ts             # serves the built dashboard with SPA fallback
      ws.ts                    # WebSocket broadcaster (throttled updates)
    cli/
      check.ts                 # CI mode logic (pure): samples vs contracts -> report
      main.ts                  # `drift check` command: args, files, exit codes
  client-sdk/
    trackUsage.ts              # tiny frontend helper for consumer-driven drift (copy into a frontend)
  dashboard-ui/                # React + Vite app, separate package.json
    src/
      App.tsx                  # state (useReducer), REST load + WebSocket merge
      api.ts                   # fetch helpers for /__drift/api
      types.ts                 # API shapes (copied from the server on purpose)
      hooks/useDriftSocket.ts  # WebSocket with auto-reconnect + refetch
      components/              # EventFeed, EndpointTable, ContractViewer
  mock-backend/
    server.ts                  # demo backend with switchable "mutations"
    traffic.ts                 # demo traffic generator (calls the backend through Drift)
  test/                        # mirrors src/
    core/ proxy/ analysis/ contracts/ storage/ api/ cli/ client-sdk/ mock-backend/
    integration/               # full Drift instances: proxy, persistence, demo, differentiators
    helpers/                   # randomJson (seeded), http, mongo (in-memory MongoDB), ws client
  bench/
    run.ts                     # autocannon: direct vs minimal proxy vs Drift -> results.md
    backend.ts                 # minimal fixed-body backend for the benchmark
    minimalProxy.ts            # bare node:http proxy, the baseline
```

## 5. Core behavior, in detail

### 5.1 Proxy (must never break the app)

- Forward method, path, query, headers, and body to the target backend unchanged (apart from standard hop-by-hop headers).
- Stream the backend response to the client **as it arrives**. Do not buffer the whole body before responding.
- At the same time, collect a **copy** of the body chunks for analysis.
- Only collect for responses where `content-type` contains `application/json` and status is 2xx. Everything else passes through with no copying.
- Cap the copy at a configurable size (default 1 MB). If exceeded, stop collecting and skip analysis for that response.
- If `content-encoding` is gzip/br/deflate, decompress **only the copy** for analysis. The client always receives the original bytes.
- Analysis runs **after** the response has been sent, via an async queue. Analysis errors must be caught and logged, and must **never** affect the client response.
- If the backend is down, return a proper 502 without crashing Drift.
- Optional config: `sampleRate` (analyze 1 in N responses) for high traffic.
- Scope limits (document, don't build): no HTTPS termination, no WebSocket-upgrade inspection (upgrades may be passed through untouched).
- `GET /__drift/health` returns 200 with basic status. Shut down gracefully on SIGINT/SIGTERM (stop accepting, flush pending writes, close Mongo).

### 5.2 Endpoint identity

Contracts are keyed by `METHOD + normalizedPath + statusCode`. Example: `GET /users/:id 200`.

`normalizePath` replaces dynamic segments with placeholders:
- pure digits -> `:id`
- UUID -> `:uuid`
- long hex strings (16+ chars, e.g. 24-char Mongo IDs) -> `:id`
- configurable extra rules in `drift.config.json` (regex -> placeholder), checked before the built-in rules

Query strings are ignored for identity. Trailing slashes and empty segments are ignored. Different status codes are different contracts (a 404 body having another shape is **not** drift).

### 5.3 Schema representation

A schema node describes what was observed at one position in the JSON:

```ts
type JsonType = "string" | "number" | "boolean" | "null" | "object" | "array";

interface SchemaNode {
  types: Partial<Record<JsonType, number>>; // how many times each type was seen here
  count: number;                            // total observations of this node
  properties?: Record<string, {             // when "object" seen
    node: SchemaNode;
    presentCount: number;                   // in how many object observations this key existed
  }>;
  items?: SchemaNode;                       // when "array" seen: merged schema of all elements
}
```

Notes:
- Integer and float are both `number`.
- Empty arrays add no information about `items`; they must not erase learned item shape.
- A node with more than one non-null type is a **union** (e.g. `string | number`).
- `nullable` = `null` appears in `types`.
- A property is **required** if `presentCount === types.object` of the parent (it was present in every object the parent was seen as), otherwise **optional**.
- Property maps are null-prototype objects so keys like `__proto__` or `constructor` in real JSON are handled safely.
- Recursion is capped at a fixed depth (64) in both inference and comparison, so a hostile deeply nested body cannot blow the stack.
- **Privacy:** Drift stores shapes and counts only, never raw response bodies or header values.

### 5.4 Inference (the core algorithm)

`infer(value) -> SchemaNode` builds a node from one sample. `merge(a, b) -> SchemaNode` combines two nodes by summing type counts, merging properties recursively (tracking `presentCount`), and merging array `items`. Both are pure: they never mutate their inputs (they may share unchanged subtrees, so schema nodes are treated as immutable). `merge` is commutative and associative, which is tested with randomized property tests.

**Learning policy (per endpoint contract):**
1. The first `N` samples (default `N = 20`, configurable) are used only to **learn**. No drift alerts are raised during learning; the contract state is `learning`.
2. After `N` samples, the contract is **frozen** (state `stable`) and a snapshot is saved to MongoDB (write-behind) so it survives restarts.
3. Once stable, responses are compared, not merged. `POST /__drift/api/contracts/:id/relearn` resets an endpoint to `learning` after an intentional API change.
4. During learning, a field seen as `null` or missing in some samples is recorded as nullable/optional, so it is **not** flagged later.

Document the tradeoff in the README: freeze-after-N is simple and predictable but can learn a bad baseline if the API already misbehaves during learning; relearn is the escape hatch.

### 5.5 Drift detection rules

`compare(contract, observedSample, options) -> DriftFinding[]`. Each finding has: `kind`, `severity`, `path`, `expected`, `actual`.

| Kind | Trigger | Severity |
|---|---|---|
| `type_changed` | observed type at a path is not among the contract's allowed types (e.g. `number` -> `string`) | breaking |
| `field_missing` | a **required** property is absent | breaking |
| `became_nullable` | observed `null` where contract does not allow null | breaking |
| `new_field` | property not in contract (off by default; config `reportNewFields`) | info |

Rules:
- Compare recursively through nested objects and arrays, checking **every** element of an array against `items`.
- Paths are JSONPath-like: `$.user.age`. Array elements use `[*]` (`$.users[*].age`), so 100 broken elements produce one finding, not 100. Identical findings within one response are collapsed.
- If the contract allows a union, any member type is fine.
- Missing + optional property is fine. Present + unknown property is `new_field`, not an error.
- Do not report children of a path whose type already changed (if `$.user` changed from object to string, report only that).
- If learning only ever saw empty arrays at a path, there is no item shape to compare against, so elements there are not checked.
- Non-2xx and non-JSON responses are never compared (enforced by the proxy).

### 5.6 Alert dedupe

Each finding gets a **fingerprint**: hash of `endpointKey + kind + path + expected + actual`.

- First time a fingerprint is seen: create a `drift_event` and broadcast `drift:new`.
- Later occurrences: increment `occurrenceCount`, update `lastSeenAt`, broadcast a throttled `drift:update` (at most 1/sec per fingerprint).
- Track `affectedResponses` and `totalResponses` per endpoint ("37 of 120 responses affected").
- An event can be marked `resolved` via the API.

### 5.7 Storage (MongoDB)

```
contracts:       { endpointKey (unique), state, sampleCount, schema, source, updatedAt }
drift_events:    { fingerprint (unique), endpointKey, kind, severity, path,
                   expected, actual, firstSeenAt, lastSeenAt, occurrenceCount, resolved, usedByClient }
endpoint_stats:  { endpointKey (unique), totalResponses, affectedResponses }
field_usage:     { endpointKey + path (unique), readCount, lastReadAt }
```

- **The hot path never touches MongoDB.** Contracts live in an in-memory `Map`. All writes are fire-and-forget from the analysis queue (write-behind). On startup, load contracts into memory.
- Dedupe with a single atomic upsert on the unique `fingerprint` index (`findOneAndUpdate` with `$inc`, `$set`, `$setOnInsert`, `upsert: true`); use the result to choose `drift:new` vs `drift:update`.
- Batch `endpoint_stats` and `field_usage` increments in memory and flush every few seconds with `bulkWrite`.
- Create indexes explicitly (unique `fingerprint`, unique `endpointKey`, `{ resolved, lastSeenAt }`).
- If MongoDB is unreachable, Drift keeps proxying and analyzing in memory and logs a warning.

### 5.8 Dashboard + API

Everything Drift serves lives under `/__drift/`.

- `GET  /__drift/` : built React dashboard (SPA fallback to `index.html`)
- `GET  /__drift/health`
- `GET  /__drift/api/endpoints` : endpoints with state, sample count, stats
- `GET  /__drift/api/contracts/:id` : one contract rendered human-readably
- `GET  /__drift/api/events?resolved=false`
- `POST /__drift/api/events/:id/resolve`
- `POST /__drift/api/contracts/:id/relearn`
- `POST /__drift/api/usage` : field-usage reports from the client SDK (5.10)
- WebSocket at `/__drift/ws` emitting `drift:new`, `drift:update`, `contract:stable`

The dashboard shows a live event feed (kind, endpoint, path, expected vs actual, count, "used by UI" badge), a per-endpoint health table, and a contract viewer. It fetches state over REST on load, then merges WebSocket events by fingerprint. The WebSocket hook auto-reconnects and refetches after reconnecting. Three components, plain CSS, no animations, no UI libraries. **Time-box: 3-4 days.**

### 5.9 Mock backend

`mock-backend/server.ts` exposes `GET /users`, `GET /users/:id`, `GET /products/:id`, plus `POST /__mutate` with modes `none`, `age_to_string`, `rename_name`, `age_null`, `drop_field`, `new_field`.

Demo flow: run traffic in learning mode -> contract becomes stable -> call `/__mutate` -> watch the dashboard light up within a second. A second demo points Drift at a real public API (e.g. PokéAPI or GitHub) to show it learning a contract it didn't write.

### 5.10 Consumer-driven drift (differentiator)

Most drift is noise if the frontend never reads the changed field. `client-sdk/trackUsage.ts` is a tiny helper the frontend wraps around parsed responses: `trackUsage(endpointKeyOrUrl, data)` returns a JS `Proxy` that records which JSON paths are actually read (using the same `[*]` path format) and batches them to `POST /__drift/api/usage`.

- Drift keeps a per-endpoint set of used paths.
- A drift finding is marked `usedByClient: true` if its path, or any descendant path, has been read.
- The dashboard sorts used-by-client breaking drift to the top.
- Opt-in, zero dependencies, sends paths only (never values).

### 5.11 CI mode (differentiator)

`drift check --contracts <file> --samples <dir>` loads saved contracts (exported via `GET /__drift/api/contracts?export=1` or a JSON file) and recorded response samples, runs `compare`, prints a readable report, and exits with code 1 on any breaking finding. This reuses `core/` unchanged and lets drift detection run in a build pipeline.

## 6. Build order (one phase at a time, stop after each for review)

**Phase 1: Pure core logic.** `types.ts`, `schema.ts`, `infer.ts`, `merge.ts`, `normalizePath.ts`, `compare.ts` + Vitest tests, including randomized property tests (merge commutative/associative; any sample used in learning produces zero findings against the learned contract). *Done when:* all tests pass and every row of the 5.5 table is covered.

**Phase 2: Proxy with tee.** Pass-through proxy, JSON-only copy, size cap, gzip, async analysis queue, 502 handling, health endpoint, in-memory contracts. *Done when:* an integration test proves byte-identical responses with and without Drift, and an injected analysis error does not affect the client.

**Phase 3: Persistence + dedupe.** Models, indexes, write-behind, startup reload, atomic-upsert dedupe, batched stats, relearn, resolve, graceful shutdown. *Done when:* restarts keep stable contracts, repeated drift gives one event with a growing count, and the proxy works with MongoDB stopped.

**Phase 4: Dashboard + WebSocket + mock backend.** *Done when:* the demo flow in 5.9 works end to end.

**Phase 5: Differentiators.** Consumer-driven drift (5.10) and CI mode (5.11). Optional if time allows: string format detection (date-time, email, uuid) and enum detection for low-cardinality strings.

**Phase 6: Polish.** Benchmark (p50/p99 overhead, direct vs proxied), Dockerfile + compose, README with architecture diagram, demo GIF, prior art, design decisions, resume bullet.

**Cut:** OpenAPI import mode. Do not build it unless I ask.

## 7. Design decisions to document in the README

1. Why analysis runs off the hot path (latency and safety).
2. Why the stream is teed instead of buffered.
3. Freeze-after-N vs continuous learning, and the relearn escape hatch.
4. Optional vs nullable, and why a field sometimes null in learning is not flagged later.
5. Why non-2xx responses are separate contracts.
6. Why alerts are deduped by fingerprint, and why array paths use `[*]`.
7. Why consumer-driven severity reduces noise.
8. Privacy: shapes only, never bodies.
9. Known limitations: auth-dependent response shapes, polymorphic endpoints, very large bodies, non-JSON, HTTPS.

## 8. Rules for Claude Code in this repo

- Work **one phase at a time**. At the end of each phase, summarize what was built, how to run it, and what tests cover. Then wait for my go-ahead.
- Write tests alongside code. Do not move on with failing tests.
- Prefer small pure functions in `core/`. Keep networking and storage out of the core logic.
- TypeScript strict. No `any` unless commented with a reason.
- Keep dependencies minimal. Ask before adding any package not listed in section 3.
- Never block or slow the proxy response path with analysis work or database calls.
- Keep the React dashboard small and boring.
- Explain non-obvious decisions in short code comments. I need to explain this code in an interview, so favor readable over clever.
- Do not add features outside this spec without asking.
- If something in the spec is ambiguous or seems wrong, ask instead of guessing.

## 9. Resume line (fill in real numbers at the end)

> Built **Drift**, an Express proxy that infers JSON response schemas from live traffic and detects API contract drift (type changes, missing fields, new nullability) with **~11 ms** p99 latency overhead at 500 req/s; ranks alerts by which fields the frontend actually reads, deduplicates them with MongoDB history, and streams them to a real-time React dashboard over WebSockets; includes a CI mode that fails builds on breaking drift. MERN stack, TypeScript, Docker.
