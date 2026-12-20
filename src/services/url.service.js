import { nanoid } from 'nanoid';
import { pool } from '../config/db.js';
import { AppError } from '../middlewares/errorHandler.js';

const PG_UNIQUE_VIOLATION = '23505';
const MAX_CODE_RETRIES = 5;
const SHORT_CODE_LENGTH = 7;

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

// Day 2 will add: resolveShortUrl (Cache-Aside + Negative Caching) & deleteShortUrl
