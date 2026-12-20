import { AppError } from './errorHandler.js';

/**
 * Express middleware factory to validate req.body / req.params / req.query with Zod.
 * Replaces validated properties with parsed output so defaults/transforms take effect.
 */
export function validate(schema, source = 'body') {
  return (req, _res, next) => {
    const result = schema.safeParse(req[source]);

    if (!result.success) {
      const details = result.error.issues.map((issue) => ({
        field: issue.path.join('.') || source,
        message: issue.message,
      }));
      return next(new AppError('Validation failed', 400, details));
    }

    if (source === 'query') {
      // Express 5 defines req.query as a getter-only property
      req.validatedQuery = result.data;
    } else {
      req[source] = result.data;
    }
    return next();
  };
}
