# LinkPulse (`linkplus`)

High-throughput URL shortener and click analytics backend built with **Node.js**, **Express**, **PostgreSQL (`pg`)**, **Redis**, **BullMQ**, **Docker**, and **k6**.

Uses raw parameterized SQL (`pg`) instead of an ORM to practice indexes, unique constraint handling (`23505`), `GROUP BY` aggregations, and query planning (`EXPLAIN ANALYZE`).

## Architecture

```text
Write path:   POST /api/urls ──► Zod ──► Rate Limiter (Redis ZSET) ──► Postgres (urls)

Hot path:     GET /:shortCode ──► Redis Cache-Aside (+ Negative Cache) ──► 302 Redirect
                                        │ (cache miss only)
                                        ▼
                                   Postgres (urls)
                                        │
                                        └──► non-blocking enqueue ──► BullMQ (Redis)

Async path:   worker.js ──► Parse UA + SHA-256 hash IP ──► Postgres (click_events)

Read path:    GET /api/urls/:shortCode/analytics ──► Raw SQL (GROUP BY / DATE_TRUNC)
```

## 5-Day Roadmap

- **Day 1:** Project setup, Docker (Postgres 16 + Redis 7), schema + composite index, Zod validation, Redis ZSET sliding-window rate limiter, `POST /api/urls`
- **Day 2:** Sub-10ms `GET /:shortCode` (302), Redis Cache-Aside, Negative Caching, BullMQ producer, `DELETE /api/urls/:shortCode`
- **Day 3:** BullMQ `worker.js` (UA parsing, IP hashing, DB insert), raw SQL analytics API (`GET /api/urls/:shortCode/analytics`), `EXPLAIN ANALYZE`
- **Day 4:** Hardening, link metadata/listing, logging, retry/backoff, Dockerfile + full Compose setup, smoke tests
- **Day 5:** k6 load testing, sync vs async redirect benchmark, documented tradeoffs

## Quick Start (Day 1)

1. Copy environment variables:
   ```bash
   cp .env.example .env
   ```
2. Install dependencies:
   ```bash
   npm install
   ```
3. Start PostgreSQL and Redis:
   ```bash
   docker compose up -d
   ```
4. Verify tables exist:
   ```bash
   docker exec -it linkpulse-postgres psql -U linkpulse -d linkpulse_db -c "\dt"
   ```
5. Start the API server:
   ```bash
   npm run dev
   ```

## Day 1 Endpoints

- `GET /health` — verifies PostgreSQL and Redis connectivity
- `POST /api/urls` — creates a short URL (rate limited: 20 req/min per IP)
  ```json
  {
    "originalUrl": "https://example.com/some/long/path",
    "customAlias": "my-link",
    "expiresInHours": 24
  }
  ```

### Day 1 Verification

- Random short URL (`POST /api/urls`) → `201 Created`
- Same `customAlias` (`"my-link"`) twice → first `201 Created`, second `409 Conflict`
- `javascript:alert(1)` → `400 Bad Request`
- 21st request within 60s from same IP → `429 Too Many Requests`
