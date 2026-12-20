import { z } from 'zod';

function isSafeHttpUrl(value) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export const createUrlSchema = z.object({
  originalUrl: z
    .string({ error: 'originalUrl is required and must be a string' })
    .trim()
    .min(1, 'originalUrl cannot be empty')
    .max(2048, 'originalUrl must be at most 2048 characters')
    .refine(isSafeHttpUrl, {
      message: 'originalUrl must be a valid http:// or https:// URL',
    }),
  customAlias: z
    .string()
    .trim()
    .min(4, 'customAlias must be between 4 and 20 characters')
    .max(20, 'customAlias must be between 4 and 20 characters')
    .regex(/^[a-zA-Z0-9-]+$/, 'customAlias may only contain letters, numbers, and hyphens')
    .optional(),
  expiresInHours: z
    .number({ error: 'expiresInHours must be a number' })
    .finite('expiresInHours must be a finite number')
    .positive('expiresInHours must be greater than 0')
    .max(8760, 'expiresInHours cannot exceed 8760 hours (1 year)')
    .optional(),
});

export const SHORT_CODE_REGEX = /^[a-zA-Z0-9_-]{1,32}$/;

export const shortCodeParamSchema = z.object({
  shortCode: z
    .string({ error: 'shortCode is required' })
    .regex(SHORT_CODE_REGEX, 'Invalid shortCode format'),
});

export const listUrlsQuerySchema = z.object({
  limit: z.coerce
    .number({ error: 'limit must be a number' })
    .int('limit must be an integer')
    .min(1, 'limit must be at least 1')
    .max(100, 'limit cannot exceed 100')
    .default(20),
  offset: z.coerce
    .number({ error: 'offset must be a number' })
    .int('offset must be an integer')
    .min(0, 'offset cannot be negative')
    .default(0),
});
