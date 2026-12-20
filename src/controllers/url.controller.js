import { enqueueClickEvent } from '../queues/analytics.queue.js';
import {
  createShortUrl,
  deleteShortUrl,
  getUrlMetadata,
  listUrls,
  resolveShortUrl,
} from '../services/url.service.js';
import { SHORT_CODE_REGEX } from '../validators/url.validator.js';

export async function handleCreateUrl(req, res, next) {
  try {
    const created = await createShortUrl(req.body);
    return res.status(201).json(created);
  } catch (err) {
    return next(err);
  }
}

export async function handleRedirect(req, res, next) {
  try {
    const { shortCode } = req.params;

    // Fast-reject non-code paths (e.g., /favicon.ico, /robots.txt) without touching Redis or DB
    if (!SHORT_CODE_REGEX.test(shortCode)) {
      return res.status(404).json({ error: 'Short URL not found' });
    }

    const result = await resolveShortUrl(shortCode);
    res.setHeader('X-Cache', result.cacheStatus);

    if (result.status === 'not_found') {
      return res.status(404).json({ error: 'Short URL not found' });
    }

    if (result.status === 'expired') {
      return res.status(410).json({ error: 'Short URL has expired' });
    }

    // Fire-and-forget enqueue so analytics never block or fail the 302 redirect
    void enqueueClickEvent({
      urlId: result.url.id,
      ip: req.ip || req.socket?.remoteAddress || 'unknown',
      userAgent: req.get('user-agent') || '',
      referrer: req.get('referer') || null,
      clickedAt: new Date().toISOString(),
    });

    // 302 Found (not 301) ensures browsers don't permanently bypass click tracking
    res.setHeader('Cache-Control', 'no-store');
    return res.redirect(302, result.url.originalUrl);
  } catch (err) {
    return next(err);
  }
}

export async function handleDeleteUrl(req, res, next) {
  try {
    const deleted = await deleteShortUrl(req.params.shortCode);
    return res.status(200).json(deleted);
  } catch (err) {
    return next(err);
  }
}

export async function handleGetUrlMetadata(req, res, next) {
  try {
    const metadata = await getUrlMetadata(req.params.shortCode);
    return res.status(200).json(metadata);
  } catch (err) {
    return next(err);
  }
}

export async function handleListUrls(req, res, next) {
  try {
    const result = await listUrls(req.validatedQuery || req.query);
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}
