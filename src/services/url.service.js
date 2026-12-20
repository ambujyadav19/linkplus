import { nanoid } from 'nanoid';
import { pool } from '../config/db.js';
import { redis } from '../config/redis.js';
import { AppError } from '../middlewares/errorHandler.js';

const PG_UNIQUE_VIOLATION = '23505';
const MAX_CODE_RETRIES = 5;
const SHORT_CODE_LENGTH = 7;

const CACHE_KEY_PREFIX = 'url:';
const NEGATIVE_NOT_FOUND = '__NOT_FOUND__';
const NEGATIVE_EXPIRED = '__EXPIRED__';

function getCacheTtlSeconds() {
  return Math.max(1, Number(process.env.URL_CACHE_TTL_SECONDS) || 3_600);
}

function getNegativeCacheTtlSeconds() {
  return Math.max(1, Number(process.env.NEGATIVE_CACHE_TTL_SECONDS) || 60);
}

function getCacheKey(shortCode) {
  return `${CACHE_KEY_PREFIX}${shortCode}`;
}

function formatShortUrl(shortCode) {
  const baseUrl = (process.env.BASE_URL || `http://localhost:${process.env.PORT || 3000}`)
    .replace(/\/+$/, '');
  return `${baseUrl}/${shortCode}`;
}

function buildUrlResponse(row) {
  return {
    id: row.id,
    shortCode: row.short_code,
    shortUrl: formatShortUrl(row.short_code),
    originalUrl: row.original_url,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
  };
}

async function setCacheSafe(key, value, ttlSeconds) {
  try {
    await redis.set(key, value, 'EX', ttlSeconds);
  } catch (err) {
    console.error('[url.service] Redis SET failed:', err.message);
  }
}

export async function invalidateUrlCache(shortCode) {
  try {
    await redis.del(getCacheKey(shortCode));
  } catch (err) {
    console.error('[url.service] Redis DEL failed:', err.message);
  }
}

function isExpired(expiresAt) {
  return expiresAt !== null && new Date(expiresAt).getTime() <= Date.now();
}

async function insertUrl({ shortCode, originalUrl, expiresAt }) {
  const query = `
    INSERT INTO urls (short_code, original_url, expires_at)
    VALUES ($1, $2, $3)
    RETURNING id, short_code, original_url, expires_at, created_at
  `;
  const { rows } = await pool.query(query, [shortCode, originalUrl, expiresAt]);
  return rows[0];
}

export async function createShortUrl({ originalUrl, customAlias, expiresInHours }) {
  const expiresAt = expiresInHours !== undefined
    ? new Date(Date.now() + expiresInHours * 3_600_000)
    : null;

  if (customAlias) {
    try {
      const row = await insertUrl({ shortCode: customAlias, originalUrl, expiresAt });
      // Clear any stale negative-cache entry from earlier 404 lookups on this alias
      await invalidateUrlCache(customAlias);
      return buildUrlResponse(row);
    } catch (err) {
      if (err.code === PG_UNIQUE_VIOLATION) {
        throw new AppError('Alias already taken', 409);
      }
      throw err;
    }
  }

  for (let attempt = 1; attempt <= MAX_CODE_RETRIES; attempt += 1) {
    const shortCode = nanoid(SHORT_CODE_LENGTH);
    try {
      const row = await insertUrl({ shortCode, originalUrl, expiresAt });
      return buildUrlResponse(row);
    } catch (err) {
      if (err.code === PG_UNIQUE_VIOLATION && attempt < MAX_CODE_RETRIES) {
        continue;
      }
      throw err;
    }
  }

  throw new AppError('Failed to generate a unique short code. Please retry.', 500);
}

/**
 * Resolves a short code using Cache-Aside + Negative Caching.
 * Returns { status: 'found' | 'not_found' | 'expired', url?, cacheStatus }.
 */
export async function resolveShortUrl(shortCode) {
  const key = getCacheKey(shortCode);

  // 1. Check Redis cache first
  let cached = null;
  try {
    cached = await redis.get(key);
  } catch (err) {
    console.error('[url.service] Redis GET failed, falling back to Postgres:', err.message);
  }

  if (cached === NEGATIVE_NOT_FOUND) {
    return { status: 'not_found', cacheStatus: 'NEG_HIT' };
  }

  if (cached === NEGATIVE_EXPIRED) {
    return { status: 'expired', cacheStatus: 'NEG_HIT' };
  }

  if (cached !== null) {
    try {
      const entry = JSON.parse(cached);
      if (isExpired(entry.expiresAt)) {
        await setCacheSafe(key, NEGATIVE_EXPIRED, getNegativeCacheTtlSeconds());
        return { status: 'expired', cacheStatus: 'HIT' };
      }
      return { status: 'found', url: entry, cacheStatus: 'HIT' };
    } catch {
      // Corrupted cache entry — fall through to Postgres and overwrite
      console.warn(`[url.service] Invalid cache payload for key "${key}", refetching from DB`);
    }
  }

  // 2. Cache miss -> query Postgres
  const { rows } = await pool.query(
    `SELECT id, original_url, expires_at FROM urls WHERE short_code = $1`,
    [shortCode],
  );

  if (rows.length === 0) {
    await setCacheSafe(key, NEGATIVE_NOT_FOUND, getNegativeCacheTtlSeconds());
    return { status: 'not_found', cacheStatus: 'MISS' };
  }

  const row = rows[0];
  if (isExpired(row.expires_at)) {
    await setCacheSafe(key, NEGATIVE_EXPIRED, getNegativeCacheTtlSeconds());
    return { status: 'expired', cacheStatus: 'MISS' };
  }

  const entry = {
    id: row.id,
    originalUrl: row.original_url,
    expiresAt: row.expires_at,
  };

  // Cap positive cache TTL to remaining link lifetime so expired links aren't served stale
  let ttlSeconds = getCacheTtlSeconds();
  if (row.expires_at !== null) {
    const remainingSeconds = Math.floor((new Date(row.expires_at).getTime() - Date.now()) / 1000);
    if (remainingSeconds <= 0) {
      await setCacheSafe(key, NEGATIVE_EXPIRED, getNegativeCacheTtlSeconds());
      return { status: 'expired', cacheStatus: 'MISS' };
    }
    ttlSeconds = Math.min(ttlSeconds, remainingSeconds);
  }

  await setCacheSafe(key, JSON.stringify(entry), ttlSeconds);
  return { status: 'found', url: entry, cacheStatus: 'MISS' };
}

export async function deleteShortUrl(shortCode) {
  const { rows } = await pool.query(
    `DELETE FROM urls WHERE short_code = $1 RETURNING id, short_code`,
    [shortCode],
  );

  if (rows.length === 0) {
    throw new AppError('Short URL not found', 404);
  }

  await invalidateUrlCache(shortCode);
  return { deleted: true, shortCode: rows[0].short_code };
}

export async function getUrlMetadata(shortCode) {
  const { rows } = await pool.query(
    `SELECT
       u.id,
       u.short_code,
       u.original_url,
       u.expires_at,
       u.created_at,
       COUNT(c.id)::int AS total_clicks
     FROM urls u
     LEFT JOIN click_events c ON c.url_id = u.id
     WHERE u.short_code = $1
     GROUP BY u.id`,
    [shortCode],
  );

  if (rows.length === 0) {
    throw new AppError('Short URL not found', 404);
  }

  const row = rows[0];
  return {
    ...buildUrlResponse(row),
    totalClicks: row.total_clicks,
    expired: isExpired(row.expires_at),
  };
}

export async function listUrls({ limit = 20, offset = 0 } = {}) {
  const [itemsRes, countRes] = await Promise.all([
    pool.query(
      `SELECT id, short_code, original_url, expires_at, created_at
       FROM urls
       ORDER BY created_at DESC, id DESC
       LIMIT $1 OFFSET $2`,
      [limit, offset],
    ),
    pool.query(`SELECT COUNT(*)::int AS total FROM urls`),
  ]);

  const total = countRes.rows[0]?.total || 0;
  const items = itemsRes.rows.map(buildUrlResponse);

  return {
    items,
    pagination: {
      limit,
      offset,
      total,
      hasMore: offset + items.length < total,
    },
  };
}
