import { randomUUID } from 'node:crypto';

/**
 * Lightweight structured JSON request logger.
 * Includes X-Request-Id, latency in ms, and X-Cache status for hot-path observability.
 */
export function requestLogger(req, res, next) {
  const start = process.hrtime.bigint();
  const requestId = req.get('x-request-id') || randomUUID();
  res.setHeader('X-Request-Id', requestId);

  res.on('finish', () => {
    const durationMs = Number(process.hrtime.bigint() - start) / 1e6;
    const entry = {
      time: new Date().toISOString(),
      requestId,
      method: req.method,
      path: req.originalUrl,
      status: res.statusCode,
      durationMs: Number(durationMs.toFixed(2)),
      cache: res.getHeader('X-Cache') || null,
    };

    if (process.env.LOG_FORMAT !== 'silent') {
      console.log(JSON.stringify(entry));
    }
  });

  next();
}
