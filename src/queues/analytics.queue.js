import { Queue } from 'bullmq';
import { createBullMQConnection } from '../config/redis.js';
import { ANALYTICS_QUEUE_NAME } from './analytics.constants.js';

export { ANALYTICS_QUEUE_NAME };

const connection = createBullMQConnection();

connection.on('error', (err) => {
  console.error('[analytics-queue] Redis error:', err.message);
});

export const analyticsQueue = new Queue(ANALYTICS_QUEUE_NAME, {
  connection,
  defaultJobOptions: {
    attempts: 3,
    backoff: {
      type: 'exponential',
      delay: 1_000,
    },
    removeOnComplete: {
      age: 3_600,
      count: 1_000,
    },
    removeOnFail: {
      age: 86_400,
      count: 5_000,
    },
  },
});

/**
 * Enqueues a click event asynchronously without blocking or failing the redirect response.
 */
export async function enqueueClickEvent(payload) {
  try {
    await analyticsQueue.add('click', payload);
  } catch (err) {
    console.error('[analytics-queue] Failed to enqueue click event:', err.message);
  }
}

export async function closeAnalyticsQueue() {
  await analyticsQueue.close();
  await connection.quit();
}
