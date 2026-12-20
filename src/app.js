import express from 'express';
import { verifyDbConnection } from './config/db.js';
import { verifyRedisConnection } from './config/redis.js';
import { handleRedirect } from './controllers/url.controller.js';
import { errorHandler, notFoundHandler } from './middlewares/errorHandler.js';
import apiRoutes from './routes/index.js';

const app = express();

app.set('trust proxy', true);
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

app.get('/:shortCode', handleRedirect);

app.use(notFoundHandler);
app.use(errorHandler);

export default app;
