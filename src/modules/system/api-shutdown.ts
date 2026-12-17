import { BeforeApplicationShutdown, Injectable, OnApplicationShutdown } from '@nestjs/common';
import mongoose from 'mongoose';
import { redis } from '../../shared/utils/redis.utils';
import { quoteNotificationsQueue } from '../../shared/queues/quoteNotifications.queue';
import { disconnectKafka } from '../../infrastructure/kafka/config/kafka.config';
import { getIO } from '../notifications/notification.socket';

@Injectable()
export class ApiShutdown implements BeforeApplicationShutdown, OnApplicationShutdown {
  async beforeApplicationShutdown() {
    const io = getIO();
    if (io) await new Promise<void>(resolve => io.close(() => resolve()));
  }

  async onApplicationShutdown() {
    // These shared clients are created outside Nest's managed connection lifecycle.
    const results = await Promise.allSettled([
      quoteNotificationsQueue?.close(),
      disconnectKafka(),
      mongoose.disconnect(),
    ]);
    redis.disconnect();
    const failure = results.find(result => result.status === 'rejected');
    if (failure?.status === 'rejected') throw failure.reason;
  }
}
