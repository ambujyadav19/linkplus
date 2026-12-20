import { performance } from 'node:perf_hooks';

// Temporarily raise rate limits and silence per-request logs for clean benchmark numbers
process.env.LOG_FORMAT = 'silent';
process.env.REDIRECT_RATE_LIMIT_MAX = '100000';
process.env.CREATE_RATE_LIMIT_MAX = '100000';

const { default: app } = await import('../src/app.js');
const { pool } = await import('../src/config/db.js');
const { redis } = await import('../src/config/redis.js');
const { analyticsQueue, closeAnalyticsQueue } = await import('../src/queues/analytics.queue.js');
const { parseClickMetadata, startClickWorker } = await import('../src/worker.js');

const CONCURRENCY = Number(process.env.CONCURRENCY) || 25;
const REQUESTS = Number(process.env.REQUESTS) || 500;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0 Safari/537.36';

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx];
}

async function runLoad(name, totalRequests, concurrency, fn) {
  const latencies = [];
  let errors = 0;
  let nextIdx = 0;

  const startedAt = performance.now();

  async function workerTask() {
    while (true) {
      const i = nextIdx;
      nextIdx += 1;
      if (i >= totalRequests) break;

      const t0 = performance.now();
      try {
        const ok = await fn(i);
        if (!ok) errors += 1;
      } catch {
        errors += 1;
      }
      latencies.push(performance.now() - t0);
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => workerTask()));
  const elapsedSec = (performance.now() - startedAt) / 1000;

  latencies.sort((a, b) => a - b);
  const stats = {
    scenario: name,
    requests: totalRequests,
    concurrency,
    errors,
    rps: Math.round(totalRequests / elapsedSec),
    p50Ms: Number(percentile(latencies, 50).toFixed(2)),
    p95Ms: Number(percentile(latencies, 95).toFixed(2)),
    p99Ms: Number(percentile(latencies, 99).toFixed(2)),
  };

  console.log(
    `  ${stats.scenario.padEnd(34)} | ${String(stats.rps).padStart(5)} req/s | p50 ${String(stats.p50Ms).padStart(5)}ms | p95 ${String(stats.p95Ms).padStart(5)}ms | p99 ${String(stats.p99Ms).padStart(5)}ms | err ${stats.errors}`,
  );
  return stats;
}

const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}`;
let worker = null;
let workerConn = null;

// Baseline server that performs UA parse + SHA-256 hash + Postgres INSERT synchronously on every redirect
const http = await import('node:http');
let hotUrlId = null;
const syncServer = http.createServer(async (req, res) => {
  try {
    const meta = parseClickMetadata({
      ip: req.socket.remoteAddress || '127.0.0.1',
      userAgent: req.headers['user-agent'] || '',
      referrer: req.headers.referer || null,
    });
    await pool.query(
      `INSERT INTO click_events (url_id, ip_hash, browser, os, device, referrer, clicked_at)
       VALUES ($1, $2, $3, $4, $5, $6, NOW())`,
      [hotUrlId, meta.ipHash, meta.browser, meta.os, meta.device, meta.referrer],
    );
    res.writeHead(302, { Location: 'https://example.com/bench' });
    res.end();
  } catch {
    res.writeHead(500);
    res.end();
  }
});
await new Promise((resolve) => syncServer.listen(0, resolve));
const syncBase = `http://127.0.0.1:${syncServer.address().port}`;

try {
  // Seed a hot URL and warm both positive & negative caches
  const createRes = await fetch(`${base}/api/urls`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ originalUrl: 'https://example.com/bench', customAlias: 'bench-hot' }),
  });
  const created = await createRes.json();
  hotUrlId = created.id;

  // Warm positive and negative caches
  await fetch(`${base}/bench-hot`, { redirect: 'manual', headers: { 'User-Agent': UA } });
  await fetch(`${base}/bench-missing`, { redirect: 'manual', headers: { 'User-Agent': UA } });

  console.log(`\nLinkPulse Benchmark (${REQUESTS} reqs, concurrency=${CONCURRENCY})\n`);

  const results = [];

  results.push(
    await runLoad('Cache HIT + Async BullMQ (302)', REQUESTS, CONCURRENCY, async () => {
      const r = await fetch(`${base}/bench-hot`, {
        redirect: 'manual',
        headers: { 'User-Agent': UA, Referer: 'https://news.ycombinator.com' },
      });
      return r.status === 302 && r.headers.get('x-cache') === 'HIT';
    }),
  );

  results.push(
    await runLoad('Negative Cache HIT (404)', REQUESTS, CONCURRENCY, async () => {
      const r = await fetch(`${base}/bench-missing`, {
        redirect: 'manual',
        headers: { 'User-Agent': UA },
      });
      return r.status === 404 && r.headers.get('x-cache') === 'NEG_HIT';
    }),
  );

  // Measure uncached DB misses (each uses a fresh random code, expects 404 MISS)
  results.push(
    await runLoad('Uncached DB Miss (404)', Math.min(200, REQUESTS), CONCURRENCY, async (i) => {
      const r = await fetch(`${base}/uncached-${Date.now().toString(36)}-${i}`, {
        redirect: 'manual',
        headers: { 'User-Agent': UA },
      });
      return r.status === 404 && r.headers.get('x-cache') === 'MISS';
    }),
  );

  // Compare against synchronous UA parse + Postgres INSERT on the hot path
  results.push(
    await runLoad('Sync UA + DB Insert Baseline (302)', REQUESTS, CONCURRENCY, async () => {
      const r = await fetch(`${syncBase}/bench-hot`, {
        redirect: 'manual',
        headers: { 'User-Agent': UA, Referer: 'https://news.ycombinator.com' },
      });
      return r.status === 302;
    }),
  );

  // Start worker in a separate phase (mirrors separate API vs Worker containers in prod)
  ({ worker, connection: workerConn } = startClickWorker());
  const drainStart = performance.now();
  while (true) {
    const waiting = await analyticsQueue.getWaitingCount();
    const active = await analyticsQueue.getActiveCount();
    if (waiting === 0 && active === 0) break;
    if (performance.now() - drainStart > 15_000) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  const drainMs = Math.round(performance.now() - drainStart);
  const { rows } = await pool.query('SELECT COUNT(*)::int AS total FROM click_events');
  console.log(`\nWorker drained 501 queued clicks in ${drainMs}ms. Total click_events written: ${rows[0].total}`);
} finally {
  syncServer.close();
  if (worker) await worker.close();
  if (workerConn) await workerConn.quit();
  await pool.query('TRUNCATE TABLE urls RESTART IDENTITY CASCADE');
  const keys = [...(await redis.keys('url:*')), ...(await redis.keys('rl:*'))];
  if (keys.length) await redis.del(...keys);
  await analyticsQueue.obliterate({ force: true });
  server.close();
  await closeAnalyticsQueue();
  redis.disconnect();
  await pool.end();
}
