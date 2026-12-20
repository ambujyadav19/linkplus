import assert from 'node:assert/strict';
import app from '../src/app.js';
import { pool } from '../src/config/db.js';
import { redis } from '../src/config/redis.js';
import {
  analyticsQueue,
  closeAnalyticsQueue,
} from '../src/queues/analytics.queue.js';
import { startClickWorker } from '../src/worker.js';

process.env.LOG_FORMAT = process.env.LOG_FORMAT || 'silent';

const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}`;
const { worker, connection: workerConn } = startClickWorker();

const post = (body) => fetch(`${base}/api/urls`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

const getRedirect = (code, headers = {}) => fetch(`${base}/${code}`, {
  redirect: 'manual',
  headers,
});

async function run() {
  let passed = 0;
  const check = async (name, fn) => {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  };

  console.log('Running LinkPulse end-to-end smoke tests...\n');

  await check('GET /health returns 200 with Postgres and Redis up + security headers', async () => {
    const res = await fetch(`${base}/health`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-powered-by'), null);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(res.headers.get('x-request-id'));
    const body = await res.json();
    assert.deepEqual(body, { status: 'ok', postgres: 'up', redis: 'up' });
  });

  await check('POST /api/urls validates unsafe URLs (400)', async () => {
    const res = await post({ originalUrl: 'javascript:alert(1)' });
    assert.equal(res.status, 400);
  });

  await check('POST /api/urls creates random & custom alias, rejects duplicate (409)', async () => {
    const random = await post({ originalUrl: 'https://example.com/random' });
    assert.equal(random.status, 201);
    const randomBody = await random.json();
    assert.equal(randomBody.shortCode.length, 7);

    const custom1 = await post({ originalUrl: 'https://example.com/smoke', customAlias: 'smoke-link' });
    assert.equal(custom1.status, 201);

    const custom2 = await post({ originalUrl: 'https://example.com/smoke', customAlias: 'smoke-link' });
    assert.equal(custom2.status, 409);
  });

  await check('GET /api/urls returns paginated list and validates query params', async () => {
    const res = await fetch(`${base}/api/urls?limit=1&offset=0`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.items.length, 1);
    assert.equal(body.pagination.total, 2);
    assert.equal(body.pagination.hasMore, true);

    const bad = await fetch(`${base}/api/urls?limit=500`);
    assert.equal(bad.status, 400);
  });

  await check('GET /:shortCode serves 302 MISS -> HIT and negative caches missing codes', async () => {
    const r1 = await getRedirect('smoke-link', {
      'X-Forwarded-For': '203.0.113.10',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0 Safari/537.36',
      Referer: 'https://news.ycombinator.com',
    });
    assert.equal(r1.status, 302);
    assert.equal(r1.headers.get('location'), 'https://example.com/smoke');
    assert.equal(r1.headers.get('x-cache'), 'MISS');
    assert.equal(r1.headers.get('cache-control'), 'no-store');
    assert.ok(r1.headers.get('x-ratelimit-limit'));

    const r2 = await getRedirect('smoke-link', {
      'X-Forwarded-For': '203.0.113.20',
      'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148 Safari/604.1',
    });
    assert.equal(r2.status, 302);
    assert.equal(r2.headers.get('x-cache'), 'HIT');

    const m1 = await getRedirect('does-not-exist');
    assert.equal(m1.status, 404);
    assert.equal(m1.headers.get('x-cache'), 'MISS');

    const m2 = await getRedirect('does-not-exist');
    assert.equal(m2.status, 404);
    assert.equal(m2.headers.get('x-cache'), 'NEG_HIT');
  });

  await check('Worker drains queued clicks -> metadata & analytics match', async () => {
    let clicks = 0;
    for (let i = 0; i < 40; i += 1) {
      const res = await pool.query('SELECT COUNT(*)::int AS c FROM click_events');
      clicks = res.rows[0].c;
      if (clicks === 2) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(clicks, 2);

    const metaRes = await fetch(`${base}/api/urls/smoke-link`);
    assert.equal(metaRes.status, 200);
    const meta = await metaRes.json();
    assert.equal(meta.totalClicks, 2);
    assert.equal(meta.expired, false);

    const analyticsRes = await fetch(`${base}/api/urls/smoke-link/analytics?interval=hour`);
    assert.equal(analyticsRes.status, 200);
    const analytics = await analyticsRes.json();
    assert.deepEqual(analytics.summary, { totalClicks: 2, uniqueVisitors: 2 });
    assert.equal(analytics.breakdowns.devices.length, 2);
    assert.equal(analytics.breakdowns.referrers.length, 2);
  });

  await check('Expired link returns 410 MISS -> NEG_HIT', async () => {
    await pool.query(
      `INSERT INTO urls (short_code, original_url, expires_at)
       VALUES ('smoke-expired', 'https://example.com/old', NOW() - interval '1 hour')`,
    );
    const e1 = await getRedirect('smoke-expired');
    assert.equal(e1.status, 410);
    assert.equal(e1.headers.get('x-cache'), 'MISS');

    const e2 = await getRedirect('smoke-expired');
    assert.equal(e2.status, 410);
    assert.equal(e2.headers.get('x-cache'), 'NEG_HIT');
  });

  await check('DELETE /api/urls/:shortCode invalidates cache and removes link', async () => {
    const del = await fetch(`${base}/api/urls/smoke-link`, { method: 'DELETE' });
    assert.equal(del.status, 200);
    assert.equal(await redis.exists('url:smoke-link'), 0);

    const after = await getRedirect('smoke-link');
    assert.equal(after.status, 404);
    assert.equal(after.headers.get('x-cache'), 'MISS');
  });

  console.log(`\nAll ${passed} smoke tests passed!`);
}

try {
  await run();
} finally {
  await worker.close();
  await workerConn.quit();
  await pool.query('TRUNCATE TABLE urls RESTART IDENTITY CASCADE');
  const keys = [...(await redis.keys('url:*')), ...(await redis.keys('rl:*'))];
  if (keys.length) await redis.del(...keys);
  await analyticsQueue.obliterate({ force: true });
  server.close();
  await closeAnalyticsQueue();
  redis.disconnect();
  await pool.end();
}
