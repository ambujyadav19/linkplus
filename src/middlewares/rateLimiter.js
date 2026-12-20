import { randomUUID } from 'node:crypto';
import { redis } from '../config/redis.js';

// Atomic sliding-window log rate limiter using a Redis ZSET.
// Returns [allowed (1 or 0), currentCount, retryAfterMs].
const SLIDING_WINDOW_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window_ms = tonumber(ARGV[2])
local max_requests = tonumber(ARGV[3])
local member = ARGV[4]

redis.call('ZREMRANGEBYSCORE', key, '-inf', now - window_ms)
local count = redis.call('ZCARD', key)

if count >= max_requests then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local retry_after_ms = window_ms
  if #oldest == 2 then
    retry_after_ms = math.max(0, math.ceil((tonumber(oldest[2]) + window_ms) - now))
  end
  return {0, count, retry_after_ms}
end

redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, window_ms)
return {1, count + 1, 0}
`;

/**
 * Creates a Redis ZSET sliding-window rate limiter middleware.
 * Swap this file directly with your Project 1 limiter if you prefer.
 */
export function createRateLimiter({
  prefix = 'rl',
  windowMs = 60_000,
  max = 20,
} = {}) {
  return async (req, res, next) => {
    const clientIp = req.ip || req.socket?.remoteAddress || 'unknown';
    const key = `${prefix}:${clientIp}`;
    const now = Date.now();
    const member = `${now}-${randomUUID()}`;

    try {
      const [allowed, count, retryAfterMs] = await redis.eval(
        SLIDING_WINDOW_LUA,
        1,
        key,
        now,
        windowMs,
        max,
        member,
      );

      res.setHeader('X-RateLimit-Limit', String(max));
      res.setHeader('X-RateLimit-Remaining', String(Math.max(0, max - count)));

      if (allowed === 0) {
        const retryAfterSec = Math.max(1, Math.ceil(retryAfterMs / 1000));
        res.setHeader('Retry-After', String(retryAfterSec));
        return res.status(429).json({
          error: 'Too many requests. Please try again later.',
          retryAfterSeconds: retryAfterSec,
        });
      }

      return next();
    } catch (err) {
      // Fail open so transient Redis issues don't completely block writes.
      // Tradeoff: flip to 503 if strict enforcement outweighs availability.
      console.error('[rateLimiter] Redis unavailable, failing open:', err.message);
      return next();
    }
  };
}
