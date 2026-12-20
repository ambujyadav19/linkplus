import { createShortUrl } from '../services/url.service.js';

export async function handleCreateUrl(req, res, next) {
  try {
    const created = await createShortUrl(req.body);
    return res.status(201).json(created);
  } catch (err) {
    return next(err);
  }
}
