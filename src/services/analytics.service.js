import { pool } from '../config/db.js';
import { AppError } from '../middlewares/errorHandler.js';

const DEFAULT_RANGE_MS = 30 * 24 * 60 * 60 * 1_000; // 30 days
const BREAKDOWN_LIMIT = 10;

// Explicit allowlist before passing truncation unit into DATE_TRUNC
const INTERVAL_MAP = {
  hour: 'hour',
  day: 'day',
  month: 'month',
};

function resolveDateRange({ from, to, interval = 'day' }) {
  const toDate = to ? new Date(to) : new Date();
  const fromDate = from ? new Date(from) : new Date(toDate.getTime() - DEFAULT_RANGE_MS);

  if (fromDate > toDate) {
    throw new AppError('from must be earlier than or equal to to', 400);
  }

  return {
    fromDate,
    toDate,
    safeInterval: INTERVAL_MAP[interval] || 'day',
  };
}

export async function getUrlAnalytics(shortCode, queryParams = {}) {
  const { fromDate, toDate, safeInterval } = resolveDateRange(queryParams);

  const urlResult = await pool.query(
    `SELECT id, short_code, original_url, expires_at, created_at
     FROM urls
     WHERE short_code = $1`,
    [shortCode],
  );

  if (urlResult.rows.length === 0) {
    throw new AppError('Short URL not found', 404);
  }

  const urlRow = urlResult.rows[0];
  const baseParams = [urlRow.id, fromDate.toISOString(), toDate.toISOString()];

  // Run all parameterized aggregations concurrently against idx_click_events_url_time
  const [summaryRes, timeSeriesRes, browsersRes, osRes, devicesRes, referrersRes] =
    await Promise.all([
      pool.query(
        `SELECT
           COUNT(*)::int AS total_clicks,
           COUNT(DISTINCT ip_hash)::int AS unique_visitors
         FROM click_events
         WHERE url_id = $1 AND clicked_at >= $2 AND clicked_at <= $3`,
        baseParams,
      ),
      pool.query(
        `SELECT
           DATE_TRUNC($4, clicked_at) AS bucket,
           COUNT(*)::int AS clicks
         FROM click_events
         WHERE url_id = $1 AND clicked_at >= $2 AND clicked_at <= $3
         GROUP BY bucket
         ORDER BY bucket ASC`,
        [...baseParams, safeInterval],
      ),
      pool.query(
        `SELECT
           COALESCE(browser, 'Unknown') AS name,
           COUNT(*)::int AS clicks
         FROM click_events
         WHERE url_id = $1 AND clicked_at >= $2 AND clicked_at <= $3
         GROUP BY name
         ORDER BY clicks DESC
         LIMIT $4`,
        [...baseParams, BREAKDOWN_LIMIT],
      ),
      pool.query(
        `SELECT
           COALESCE(os, 'Unknown') AS name,
           COUNT(*)::int AS clicks
         FROM click_events
         WHERE url_id = $1 AND clicked_at >= $2 AND clicked_at <= $3
         GROUP BY name
         ORDER BY clicks DESC
         LIMIT $4`,
        [...baseParams, BREAKDOWN_LIMIT],
      ),
      pool.query(
        `SELECT
           COALESCE(device, 'desktop') AS name,
           COUNT(*)::int AS clicks
         FROM click_events
         WHERE url_id = $1 AND clicked_at >= $2 AND clicked_at <= $3
         GROUP BY name
         ORDER BY clicks DESC
         LIMIT $4`,
        [...baseParams, BREAKDOWN_LIMIT],
      ),
      pool.query(
        `SELECT
           COALESCE(referrer, 'direct') AS name,
           COUNT(*)::int AS clicks
         FROM click_events
         WHERE url_id = $1 AND clicked_at >= $2 AND clicked_at <= $3
         GROUP BY name
         ORDER BY clicks DESC
         LIMIT $4`,
        [...baseParams, BREAKDOWN_LIMIT],
      ),
    ]);

  const summaryRow = summaryRes.rows[0] || { total_clicks: 0, unique_visitors: 0 };

  return {
    url: {
      shortCode: urlRow.short_code,
      originalUrl: urlRow.original_url,
      expiresAt: urlRow.expires_at,
      createdAt: urlRow.created_at,
    },
    range: {
      from: fromDate.toISOString(),
      to: toDate.toISOString(),
      interval: safeInterval,
    },
    summary: {
      totalClicks: summaryRow.total_clicks,
      uniqueVisitors: summaryRow.unique_visitors,
    },
    clicksOverTime: timeSeriesRes.rows,
    breakdowns: {
      browsers: browsersRes.rows,
      os: osRes.rows,
      devices: devicesRes.rows,
      referrers: referrersRes.rows,
    },
  };
}
