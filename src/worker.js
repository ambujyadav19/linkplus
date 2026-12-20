import 'dotenv/config';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { Worker } from 'bullmq';
import { UAParser } from 'ua-parser-js';
import { pool } from './config/db.js';
import { createBullMQConnection } from './config/redis.js';
import { ANALYTICS_QUEUE_NAME } from './queues/analytics.constants.js';

const PG_FOREIGN_KEY_VIOLATION = '23503';

function normalizeIp(ip) {
  if (!ip) return 'unknown';
  return ip.startsWith('::ffff:') ? ip.slice(7) : ip;
}

export function hashIp(ip) {
  const salt = process.env.IP_HASH_SALT || 'linkpulse-default-salt';
  return createHash('sha256')
    .update(`${salt}:${normalizeIp(ip)}`)
    .digest('hex');
}

function truncate(value, maxLength) {
  if (!value) return null;
  return String(value).trim().slice(0, maxLength) || null;
}

export function parseClickMetadata({ ip, userAgent, referrer }) {
  const parsed = new UAParser(userAgent || '').getResult();
  return {
    ipHash: hashIp(ip),
    browser: truncate(parsed.browser?.name, 64) || 'Unknown',
    os: truncate(parsed.os?.name, 64) || 'Unknown',
    device: truncate(parsed.device?.type, 32) || 'desktop',
    referrer: truncate(referrer, 2048),
  };
}

export async function processClickJob(job) {
  const { urlId, ip, userAgent, referrer, clickedAt } = job.data;
  const meta = parseClickMetadata({ ip, userAgent, referrer });

  try {
    await pool.query(
      `INSERT INTO click_events (url_id, ip_hash, browser, os, device, referrer, clicked_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        urlId,
        meta.ipHash,
        meta.browser,
        meta.os,
        meta.device,
        meta.referrer,
        clickedAt || new Date().toISOString(),
      ],
    );
    return { inserted: true, urlId };
  } catch (err) {
    // Link was deleted between redirect enqueue and worker write — discard instead of retrying
    if (err.code === PG_FOREIGN_KEY_VIOLATION) {
      return { inserted: false, reason: 'url_deleted', urlId };
    }
    throw err;
  }
}

export function startClickWorker() {
  const connection = createBullMQConnection();
  const concurrency = Math.max(1, Number(process.env.WORKER_CONCURRENCY) || 10);

  connection.on('error', (err) => {
    console.error('[worker] Redis error:', err.message);
  });

  const worker = new Worker(ANALYTICS_QUEUE_NAME, processClickJob, {
    connection,
    concurrency,
  });

  worker.on('completed', (job) => {
    if (process.env.LOG_FORMAT !== 'silent') {
      console.log(`[worker] Processed click job ${job.id}`);
    }
  });

  worker.on('failed', (job, err) => {
    console.error(`[worker] Job ${job?.id} failed:`, err.message);
  });

  console.log(`[worker] Listening on queue "${ANALYTICS_QUEUE_NAME}" (concurrency=${concurrency})`);

  async function shutdown(signal) {
    console.log(`[worker] Received ${signal}. Shutting down gracefully...`);
    try {
      await worker.close();
      await connection.quit();
      await pool.end();
      console.log('[worker] Shutdown complete.');
      process.exit(0);
    } catch (err) {
      console.error('[worker] Error during shutdown:', err);
      process.exit(1);
    }
  }

  return { worker, connection, shutdown };
}

// Only auto-start when executed directly via `node src/worker.js`
const isDirectRun = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isDirectRun) {
  const { shutdown } = startClickWorker();
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}
