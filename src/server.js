import 'dotenv/config';
import app from './app.js';
import { pool } from './config/db.js';
import { redis } from './config/redis.js';
import { closeAnalyticsQueue } from './queues/analytics.queue.js';

const PORT = Number(process.env.PORT) || 3000;

const server = app.listen(PORT, () => {
  console.log(`[server] LinkPulse API listening on http://localhost:${PORT}`);
});

async function shutdown(signal) {
  console.log(`[server] Received ${signal}. Shutting down gracefully...`);
  server.close(async () => {
    try {
      await Promise.allSettled([
        closeAnalyticsQueue(),
        pool.end(),
        redis.quit(),
      ]);
      console.log('[server] Connections closed.');
      process.exit(0);
    } catch (err) {
      console.error('[server] Error during shutdown:', err);
      process.exit(1);
    }
  });

  // Force exit if connections hang
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
