import { afterEach, describe, expect, it, jest } from '@jest/globals';
import Redis from 'ioredis';

jest.mock('ioredis', () => ({ __esModule: true, default: jest.fn(() => ({ on: jest.fn(), defineCommand: jest.fn() })) }));
jest.mock('./logger.util', () => ({ __esModule: true, default: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
const oldUrl = process.env.REDIS_URL;
afterEach(() => { if (oldUrl === undefined) delete process.env.REDIS_URL; else process.env.REDIS_URL = oldUrl; });

describe('Redis outage recovery', () => {
  it('continues reconnecting after the old ten-attempt cutoff with a capped delay and bounded request retries', async () => {
    process.env.REDIS_URL = 'redis://127.0.0.1:6379';
    await import('./redis.utils');
    const constructor = Redis as unknown as jest.Mock<(url: string, options: { retryStrategy: (times: number) => number; maxRetriesPerRequest: number }) => unknown>;
    const options = constructor.mock.calls[0][1];
    expect(options.maxRetriesPerRequest).toBe(3);
    expect(options.retryStrategy(1)).toBe(100);
    expect(options.retryStrategy(11)).toBeGreaterThan(0);
    expect(options.retryStrategy(10000)).toBe(3000);
  });
});
