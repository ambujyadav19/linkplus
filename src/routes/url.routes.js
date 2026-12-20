import { Router } from 'express';
import { handleGetAnalytics } from '../controllers/analytics.controller.js';
import {
  handleCreateUrl,
  handleDeleteUrl,
  handleGetUrlMetadata,
  handleListUrls,
} from '../controllers/url.controller.js';
import { createRateLimiter } from '../middlewares/rateLimiter.js';
import { validate } from '../middlewares/validate.js';
import { analyticsQuerySchema } from '../validators/analytics.validator.js';
import {
  createUrlSchema,
  listUrlsQuerySchema,
  shortCodeParamSchema,
} from '../validators/url.validator.js';

const router = Router();

const createUrlLimiter = createRateLimiter({
  prefix: 'rl:urls:create',
  windowMs: Number(process.env.CREATE_RATE_LIMIT_WINDOW_MS) || 60_000,
  max: Number(process.env.CREATE_RATE_LIMIT_MAX) || 20,
});

router.get('/', validate(listUrlsQuerySchema, 'query'), handleListUrls);
router.post('/', createUrlLimiter, validate(createUrlSchema, 'body'), handleCreateUrl);
router.get('/:shortCode', validate(shortCodeParamSchema, 'params'), handleGetUrlMetadata);
router.get(
  '/:shortCode/analytics',
  validate(shortCodeParamSchema, 'params'),
  validate(analyticsQuerySchema, 'query'),
  handleGetAnalytics,
);
router.delete('/:shortCode', validate(shortCodeParamSchema, 'params'), handleDeleteUrl);

export default router;
