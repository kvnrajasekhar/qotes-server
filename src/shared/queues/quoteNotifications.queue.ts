import { Queue } from 'bullmq';
import { redis } from '../utils/redis.utils';

const NOTIFICATIONS_ENABLED = process.env.NOTIFICATIONS_ENABLED === 'true';
const queueName = 'quote-notifications-queue';

let quoteNotificationsQueue: Queue | undefined;
function getNotificationQueue() {
  if (quoteNotificationsQueue) return quoteNotificationsQueue;
  // QueueScheduler removed in newer bullmq versions
  quoteNotificationsQueue = new Queue(queueName, {
    connection: redis,
    defaultJobOptions: {
      attempts: 3,
      backoff: {
        type: 'exponential',
        delay: 1000,
      },
      removeOnComplete: { age: 3600 },
      removeOnFail: { age: 86400 },
    },
    limiter: {
      max: 80,
      duration: 1000,
    } as any,
  });
  quoteNotificationsQueue.on('error', () =>
    console.error('Notification queue connection unavailable')
  );
  return quoteNotificationsQueue;
}

const enqueueNotificationJob = async (payload: any, opts: any = {}) => {
  if (!NOTIFICATIONS_ENABLED && payload.type !== 'password-recovery') {
    console.info('Notifications disabled; skipping notification enqueue', payload.type);
    return null;
  }

  const pending = getNotificationQueue().add(payload.type || 'send-notification', payload, {
    priority: opts.priority || 2,
    removeOnComplete: opts.removeOnComplete || { age: 3600 },
    removeOnFail: opts.removeOnFail || { age: 86400 },
    ...opts,
  });
  if (payload.type !== 'password-recovery') return pending;
  let timer: ReturnType<typeof setTimeout>;
  try {
    return await Promise.race([
      pending,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Recovery queue unavailable')), 5000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

export { quoteNotificationsQueue, enqueueNotificationJob };
