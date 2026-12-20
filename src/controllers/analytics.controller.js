import { getUrlAnalytics } from '../services/analytics.service.js';

export async function handleGetAnalytics(req, res, next) {
  try {
    const data = await getUrlAnalytics(
      req.params.shortCode,
      req.validatedQuery || req.query,
    );
    return res.status(200).json(data);
  } catch (err) {
    return next(err);
  }
}
