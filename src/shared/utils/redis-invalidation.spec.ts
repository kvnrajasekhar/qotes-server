import { describe, expect, it, jest } from '@jest/globals';
import { cacheDelPattern, redis } from './redis.utils';
jest.mock('ioredis', () => ({ __esModule: true, default: jest.fn(() => ({ on: jest.fn(), defineCommand: jest.fn(), scan: jest.fn(), unlink: jest.fn(), keys: jest.fn(), del: jest.fn() })) }));
jest.mock('./logger.util', () => ({ __esModule: true, default: { info: jest.fn(), debug: jest.fn(), error: jest.fn() } }));

describe('incremental cache invalidation', () => {
  it('continues over empty SCAN pages and bounds UNLINK even when COUNT returns a larger page', async () => {
    const keys = Array.from({ length: 501 }, (_, n) => 'qotes:cache:' + n);
    jest.mocked(redis.scan).mockResolvedValueOnce(['3', []]).mockResolvedValueOnce(['4', keys]).mockResolvedValueOnce(['0', ['qotes:cache:tail']]);
    jest.mocked(redis.unlink).mockImplementation(async (...args: unknown[]) => args.length);
    expect(await cacheDelPattern('qotes:cache:*')).toBe(502);
    expect(redis.scan).toHaveBeenNthCalledWith(2, '3', 'MATCH', 'qotes:cache:*', 'COUNT', 200);
    expect(jest.mocked(redis.unlink).mock.calls.map(args => args.length)).toEqual([200, 200, 101, 1]);
    expect(redis.keys).not.toHaveBeenCalled(); expect(redis.del).not.toHaveBeenCalled();
  });
});
