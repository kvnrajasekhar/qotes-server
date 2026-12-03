import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { randomUUID } from 'crypto';
import Redis from 'ioredis';
import { RedisThrottlerStorage } from '../../shared/guards/redis-throttler.storage';
import { AuthSessionStore, tokenDigest } from './auth-session.store';

const redisUrl = process.env.TEST_REDIS_URL;
const describeRedis = redisUrl ? describe : describe.skip;

describeRedis('Redis-backed sessions and rate limits', () => {
  let firstClient: Redis;
  let secondClient: Redis;
  let first: AuthSessionStore;
  let second: AuthSessionStore;
  const userId = randomUUID();
  const legacyUserId = randomUUID();

  beforeAll(async () => {
    const options = { lazyConnect: true, connectTimeout: 3000, retryStrategy: () => null };
    firstClient = new Redis(redisUrl, options);
    secondClient = new Redis(redisUrl, options);
    await Promise.all([firstClient.connect(), secondClient.connect()]);
    first = new AuthSessionStore(firstClient);
    second = new AuthSessionStore(secondClient);
  });

  afterAll(async () => {
    if (firstClient?.status === 'ready') {
      await firstClient.del(`qotes:auth:{${userId}}:session`);
      await firstClient.del(
        `qotes:auth:{${legacyUserId}}:session`,
        `qotes:auth:{${legacyUserId}}:revoked:${tokenDigest('legacy-access')}`
      );
    }
    firstClient?.disconnect();
    secondClient?.disconnect();
  });

  it('allows one concurrent rotation and revokes the winning session across clients', async () => {
    await first.start(userId, 'session-id', 'presented-refresh');
    expect(await second.isAccessActive(userId, 'session-id', 'access')).toBe(true);

    const rotations = await Promise.all([
      first.rotate(userId, 'session-id', 'presented-refresh', 'next-a', false),
      second.rotate(userId, 'session-id', 'presented-refresh', 'next-b', false),
    ]);
    expect(rotations.filter(Boolean)).toHaveLength(1);

    await second.end(userId, 'session-id', 'access', 0);
    expect(await first.isAccessActive(userId, 'session-id', 'access')).toBe(false);
    expect(await first.rotate(userId, 'session-id', rotations[0] ? 'next-a' : 'next-b', 'replay', false)).toBe(false);
  });

  it('allows only one legacy import and preserves logout against a stale MongoDB record', async () => {
    const sessionId = tokenDigest('legacy-refresh');
    const rotations = await Promise.all([
      first.rotate(legacyUserId, sessionId, 'legacy-refresh', 'next-a', true),
      second.rotate(legacyUserId, sessionId, 'legacy-refresh', 'next-b', true),
    ]);
    expect(rotations.filter(Boolean)).toHaveLength(1);
    await first.end(legacyUserId, undefined, 'legacy-access', 60, sessionId);
    expect(await second.isAccessActive(legacyUserId, undefined, 'legacy-access')).toBe(false);
    expect(await second.isAccessActive(legacyUserId, sessionId, 'new-access')).toBe(false);
    expect(await second.rotate(legacyUserId, sessionId, 'legacy-refresh', 'replay', true)).toBe(false);
  });

  it('shares an expiring throttle counter across storage instances', async () => {
    const key = randomUUID();
    const a = new RedisThrottlerStorage(firstClient);
    const b = new RedisThrottlerStorage(secondClient);
    const hits = await Promise.all([a.increment(key, 1000), b.increment(key, 1000)]);
    expect(hits.map(hit => hit.totalHits).sort()).toEqual([1, 2]);
    expect(hits.every(hit => hit.timeToExpire === 1)).toBe(true);
    expect(await firstClient.pttl(`qotes:throttle:${key}`)).toBeGreaterThan(0);
  });
});
