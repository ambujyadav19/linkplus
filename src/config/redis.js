import Redis from 'ioredis';

const REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';

// Shared client for caching & rate limiting (fails fast instead of hanging requests)
export const redis = new Redis(REDIS_URL, {
  maxRetriesPerRequest: 2,
  enableReadyCheck: true,
});

redis.on('error', (err) => {
  console.error('[redis] Connection error:', err.message);
});

// Factory for BullMQ connections (BullMQ requires maxRetriesPerRequest: null)
export function createBullMQConnection() {
  return new Redis(REDIS_URL, {
    maxRetriesPerRequest: null,
  });
}

export async function verifyRedisConnection() {
  const pong = await redis.ping();
  return pong === 'PONG';
}
