# Benchmark results

Machine: Intel(R) Core(TM) i7-8650U CPU @ 1.90GHz, 8 logical cores, 16 GB RAM, Node v24.20.0, win32.
Tool: autocannon. Body: ~2 KB JSON. Each number is the median of 3 interleaved 8s runs.
Date: 2026-12-05. Reproduce with `npm run build && npm run bench`.

## 1. Added latency at a steady 500 req/s

| Scenario | Req/s | p50 (ms) | p90 (ms) | p99 (ms) |
|---|---:|---:|---:|---:|
| A. direct to backend | 500 | 1 | 2 | 7 |
| B. minimal node:http proxy (baseline) | 500 | 4 | 8 | 14 |
| C. Drift, JSON analyzed | 500 | 3 | 9 | 18 |

Drift adds **+2.0 ms at p50 and +11.0 ms at p99** compared to calling the backend directly.
A minimal proxy that does nothing adds +3.0 ms at p50 and +7.0 ms at p99, so most of that is the proxy hop itself.

## 2. Max throughput

| Scenario | Req/s | p50 (ms) | p90 (ms) | p99 (ms) |
|---|---:|---:|---:|---:|
| A. direct to backend | 10236 | 3 | 8 | 16 |
| B. minimal node:http proxy (baseline) | 2664 | 14 | 34 | 42 |
| C. Drift, not analyzed (text/plain) | 3082 | 12 | 28 | 46 |
| D. Drift, JSON analyzed | 1308 | 39 | 45 | 59 |
| E. Drift, JSON analyzed, every response drifting | 1774 | 23 | 41 | 55 |

Max throughput on a laptop is noisy (CPU boost and throttling change it a lot between runs), so read
these as rough. Most of the gap to "direct" is the proxy hop itself: a proxy handles two connections
per request, and here every process shares one CPU with the load generator. Section 1 is the number to quote.
