# LinkPulse (`linkplus`)

High-throughput URL shortener and click analytics backend built with **Node.js**, **Express 5**, **PostgreSQL (`pg`)**, **Redis**, **BullMQ**, **Docker**, and **k6**.

Uses raw parameterized SQL (`pg`) instead of an ORM to practice indexes, unique constraint handling (`23505`), FK handling (`23503`), `GROUP BY` / `DATE_TRUNC` aggregations, and query planning (`EXPLAIN ANALYZE`).

## Architecture

```text
Write path:   POST /api/urls ──► Zod ──► Rate Limiter (Redis ZSET Lua) ──► Postgres (urls)

Hot path:     GET /:shortCode ──► Rate Limiter ──► Redis Cache-Aside (+ Negative Cache) ──► 302 Redirect
                                                         │ (cache miss only)
                                                         ▼
                                                    Postgres (urls)
                                                         │
                                                         └──► fire-and-forget enqueue ──► BullMQ (Redis)

Async path:   worker.js (separate process/container) ──► Parse UA + SHA-256 hash IP ──► Postgres (click_events)

Read path:    GET /api/urls/:shortCode/analytics ──► Raw SQL (GROUP BY / DATE_TRUNC)
```

## API Endpoints

| Method | Path | Purpose | Notes |
| :--- | :--- | :--- | :--- |
| `GET` | `/health` | Dependency check | Verifies Postgres (`SELECT 1`) & Redis (`PING`) |
| `POST` | `/api/urls` | Create short URL | Zod URL check (`http:`/`https:` only), `customAlias` (`409` on `23505`), `nanoid(7)` retry loop, rate limited (`20/min`) |
| `GET` | `/api/urls` | List URLs | Paginated (`?limit=20&offset=0`, max `100`) |
| `GET` | `/api/urls/:shortCode` | Link metadata | Includes `totalClicks` and `expired` flag |
| `GET` | `/api/urls/:shortCode/analytics` | Click analytics | `?from=&to=&interval=hour\|day\|month`, uses `idx_click_events_url_time` |
| `DELETE` | `/api/urls/:shortCode` | Delete short URL | Removes from Postgres and invalidates Redis immediately |
| `GET` | `/:shortCode` | Redirect | `302 Found`, `Cache-Control: no-store`, `X-Cache: HIT \| MISS \| NEG_HIT`, `410` if expired |

## Quick Start

### Option A: Local Dev (Postgres + Redis in Docker)
```bash
cp .env.example .env
npm install
docker compose up -d --wait
npm run dev      # Terminal 1: API server
npm run worker   # Terminal 2: BullMQ analytics worker
```

### Option B: Full Stack in Docker (API + Worker + Postgres + Redis)
```bash
docker compose --profile full up --build -d
```

> **Note:** If port `6379` is already in use on your machine, set `REDIS_PORT=6380` and `REDIS_URL=redis://localhost:6380` in `.env`.

### Verify & Benchmark
```bash
npm run test:smoke   # 8 end-to-end checks (health, CRUD, caching, worker, analytics, delete)
npm run bench        # Live benchmark (500 reqs, concurrency=25, isolated worker drain)
```

#### With k6 (local or Docker)
```bash
# Local k6
k6 run -e BASE_URL=http://localhost:3000 loadtest.js

# Or via Docker
docker run --rm -i grafana/k6 run -e BASE_URL=http://host.docker.internal:3000 - < loadtest.js
```
Supports `-e SCENARIO=hot|negative|mixed`, `-e VUS=50`, `-e DURATION=15s`, `-e HOT_CODE=<alias>`.

## Measured Benchmark Results

Local Windows machine, Docker Postgres 16 + Redis 7, `npm run bench` (**500 requests, concurrency 25**, worker run in a separate phase to mirror separate API/Worker containers):

| Scenario | Throughput | p50 | p95 | p99 | Errors |
| :--- | ---: | ---: | ---: | ---: | ---: |
| Negative Cache HIT (`404 NEG_HIT`) | **1,796 req/s** | 12.17 ms | 17.72 ms | **23.76 ms** | 0 |
| Uncached DB Miss (`404 MISS`) | 933 req/s | 18.91 ms | 74.66 ms | 84.52 ms | 0 |
| Cache HIT + Async BullMQ (`302 HIT`) | 1,190 req/s | 18.47 ms | 37.95 ms | 50.61 ms | 0 |
| Bare Sync UA + DB Insert Baseline (`302`) | 1,471 req/s | 14.63 ms | 24.73 ms | 53.86 ms | 0 |

- **Queue drain throughput:** worker drained **501 queued clicks in 328 ms** (~1,527 jobs/s) with zero dropped rows.
- **Query plan (`EXPLAIN ANALYZE`):** `Index Scan using idx_click_events_url_time on click_events` (**0.103 ms** execution time).
- **Key finding from measuring:**
  - Running the API and worker inside the *same* Node.js event loop dropped `Cache HIT` throughput to **844 req/s**; isolating the worker immediately boosted it to **1,190 req/s (+41%)**.
  - Negative caching nearly **doubled** `404` throughput (**933 → 1,796 req/s**) and slashed `p99` tail latency by **72%** (**84.52 ms → 23.76 ms**).
  - The bare sync HTTP baseline beat our full Express `HIT` path on single-node localhost because it skipped Express middleware, structured logging, the Redis Lua rate limiter, and BullMQ job creation (3 Redis round trips per click). Next optimizations for ultra-high scale: batch/stream click writes (Redis Streams + `addBulk` / Postgres `COPY` or multi-row inserts), and add a short-TTL in-process L1 LRU cache for viral keys.

## Backend Interview Design Tradeoffs

- **`302 Found` vs `301 Moved Permanently`:** Uses `302` + `Cache-Control: no-store` so browsers don't permanently cache redirects and bypass click analytics.
- **Cache-Aside + Negative Caching:** Active links cache `{ id, originalUrl, expiresAt }` with TTL capped to remaining lifetime; missing/expired codes cache sentinel strings (`__NOT_FOUND__`, `__EXPIRED__`, 60s) to stop cache penetration. Creating a `customAlias` clears any stale negative-cache entry immediately.
- **Async BullMQ vs Sync Inserts:** Isolates redirects from DB write spikes, UA parsing CPU work, and slow analytics queries; handles deleted links gracefully (`23503` FK violation discarded instead of retried).
- **`nanoid(7)` + Retry vs Counter + Base62:** No central counter bottleneck or easily enumerable IDs; `UNIQUE` constraint (`23505`) guarantees correctness with a 5-attempt retry loop.
- **`BIGSERIAL` vs UUID:** Compact 8-byte PK keeps B-tree indexes (especially `idx_click_events_url_time`) small and fast for joins and time-range scans.
- **Atomic Redis `ZSET` Sliding-Window Lua Script:** Race-condition-free rate limiting without fixed-window boundary bursts; rejected requests don't add entries to the ZSET.
- **Privacy-Safe Analytics:** IPs are normalized and SHA-256 hashed with `IP_HASH_SALT` before storage; `COUNT(DISTINCT ip_hash)` computes unique visitors without storing raw IPs.
