import { z } from 'zod';

function isValidDateString(value) {
  return !Number.isNaN(Date.parse(value));
}

export const analyticsQuerySchema = z
  .object({
    from: z
      .string({ error: 'from must be a valid ISO date string' })
      .refine(isValidDateString, 'from must be a valid ISO date or datetime')
      .optional(),
    to: z
      .string({ error: 'to must be a valid ISO date string' })
      .refine(isValidDateString, 'to must be a valid ISO date or datetime')
      .optional(),
    interval: z
      .enum(['hour', 'day', 'month'], {
        error: 'interval must be one of: hour, day, month',
      })
      .default('day'),
  })
  .refine(
    (data) => {
      if (!data.from || !data.to) return true;
      return Date.parse(data.from) <= Date.parse(data.to);
    },
    {
      message: 'from must be earlier than or equal to to',
      path: ['from'],
    },
  );
