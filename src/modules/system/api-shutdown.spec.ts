import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import mongoose from 'mongoose';
import { ApiShutdown } from './api-shutdown';
import { redis } from '../../shared/utils/redis.utils';
import { quoteNotificationsQueue } from '../../shared/queues/quoteNotifications.queue';
import { disconnectKafka } from '../../infrastructure/kafka/config/kafka.config';
import { getIO } from '../notifications/notification.socket';

jest.mock('mongoose', () => ({ __esModule: true, default: { disconnect: jest.fn(async () => {}) } }));
jest.mock('../../shared/utils/redis.utils', () => ({ redis: { disconnect: jest.fn() } }));
jest.mock('../../shared/queues/quoteNotifications.queue', () => ({ quoteNotificationsQueue: { close: jest.fn(async () => {}) } }));
jest.mock('../../infrastructure/kafka/config/kafka.config', () => ({ disconnectKafka: jest.fn(async () => {}) }));
jest.mock('../notifications/notification.socket', () => ({ getIO: jest.fn(() => null) }));

describe('API resource shutdown', () => {
  beforeEach(() => jest.clearAllMocks());
  it('closes manually attached sockets before HTTP disposal, then closes unmanaged connections', async () => {
    let finish!: () => void;
    jest.mocked(getIO).mockReturnValueOnce({ close: (callback: () => void) => { finish = callback; } } as never);
    const lifecycle = new ApiShutdown();
    let closed = false;
    const pending = lifecycle.beforeApplicationShutdown().then(() => { closed = true; });
    await Promise.resolve(); expect(closed).toBe(false);
    finish(); await pending;
    await lifecycle.onApplicationShutdown();
    expect(quoteNotificationsQueue!.close).toHaveBeenCalledTimes(1);
    expect(disconnectKafka).toHaveBeenCalledTimes(1);
    expect(mongoose.disconnect).toHaveBeenCalledTimes(1);
    expect(redis.disconnect).toHaveBeenCalledTimes(1);
  });
  it('still disconnects Redis and MongoDB when queue close fails, and surfaces the failure', async () => {
    jest.mocked(quoteNotificationsQueue!.close).mockRejectedValueOnce(Error('queue close failed'));
    await expect(new ApiShutdown().onApplicationShutdown()).rejects.toThrow('queue close failed');
    expect(mongoose.disconnect).toHaveBeenCalledTimes(1);
    expect(redis.disconnect).toHaveBeenCalledTimes(1);
  });
});
