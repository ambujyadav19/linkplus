import { Router } from 'express';
import { handleCreateUrl } from '../controllers/url.controller.js';
import { createRateLimiter } from '../middlewares/rateLimiter.js';
import { validate } from '../middlewares/validate.js';
import { createUrlSchema } from '../validators/url.validator.js';

const router = Router();

const createUrlLimiter = createRateLimiter({
  prefix: 'rl:urls:create',
  windowMs: Number(process.env.CREATE_RATE_LIMIT_WINDOW_MS) || 60_000,
  max: Number(process.env.CREATE_RATE_LIMIT_MAX) || 20,
});

router.post('/', createUrlLimiter, validate(createUrlSchema, 'body'), handleCreateUrl);

export default router;
