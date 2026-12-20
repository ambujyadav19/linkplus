import express from 'express';
import { verifyDbConnection } from './config/db.js';
import { verifyRedisConnection } from './config/redis.js';
import { handleRedirect } from './controllers/url.controller.js';
import { errorHandler, notFoundHandler } from './middlewares/errorHandler.js';
import { createRateLimiter } from './middlewares/rateLimiter.js';
import { requestLogger } from './middlewares/requestLogger.js';
import apiRoutes from './routes/index.js';

const app = express();

app.disable('x-powered-by');
app.set('trust proxy', true);

// Minimal baseline security headers
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer-when-downgrade');
  next();
});

app.use(requestLogger);
app.use(express.json({ limit: '16kb' }));

app.get('/health', async (_req, res) => {
  try {
    const [dbOk, redisOk] = await Promise.all([
      verifyDbConnection(),
      verifyRedisConnection(),
    ]);
    const ok = dbOk && redisOk;
    return res.status(ok ? 200 : 503).json({
      status: ok ? 'ok' : 'degraded',
      postgres: dbOk ? 'up' : 'down',
      redis: redisOk ? 'up' : 'down',
    });
  } catch (err) {
    return res.status(503).json({
      status: 'error',
      error: err.message,
    });
  }
});

app.use('/api', apiRoutes);

const redirectLimiter = createRateLimiter({
  prefix: 'rl:redirect',
  windowMs: Number(process.env.REDIRECT_RATE_LIMIT_WINDOW_MS) || 60_000,
  max: Number(process.env.REDIRECT_RATE_LIMIT_MAX) || 120,
});

app.get('/:shortCode', redirectLimiter, handleRedirect);

app.use(notFoundHandler);
app.use(errorHandler);

export default app;
