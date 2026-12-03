import type { ThrottlerStorage } from '@nestjs/throttler';
import type Redis from 'ioredis';

export class RedisThrottlerStorage implements ThrottlerStorage {
  constructor(private readonly redis: Redis) {}

  async increment(key: string, ttl: number) {
    const [totalHits, remainingMs] = (await this.redis.eval(
      `
      local hits = redis.call('INCR', KEYS[1])
      if hits == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
      return { hits, redis.call('PTTL', KEYS[1]) }
      `,
      1,
      `qotes:throttle:${key}`,
      ttl
    )) as [number, number];
    return { totalHits, timeToExpire: Math.max(1, Math.ceil(remainingMs / 1000)) };
  }
}
