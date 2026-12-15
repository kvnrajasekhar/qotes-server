import { Inject, Injectable } from '@nestjs/common';
import { createHash } from 'crypto';
import type Redis from 'ioredis';

export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
export const REFRESH_TOKEN_TTL_SECONDS = 7 * 24 * 60 * 60;
export function tokenDigest(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

@Injectable()
export class AuthSessionStore {
  constructor(@Inject('REDIS_CLIENT') private readonly redis: Redis) {}
  private sessionKey(userId: string) {
    return `qotes:auth:{${userId}}:session`;
  }

  async start(userId: string, sessionId: string, refreshToken: string) {
    await this.redis.set(
      this.sessionKey(userId),
      sessionId + ':' + tokenDigest(refreshToken),
      'EX',
      REFRESH_TOKEN_TTL_SECONDS
    );
  }

  async rotate(userId: string, sessionId: string, presentedToken: string, nextToken: string) {
    return (
      (await this.redis.eval(
        `
      if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
      redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])
      return 1
    `,
        1,
        this.sessionKey(userId),
        sessionId + ':' + tokenDigest(presentedToken),
        sessionId + ':' + tokenDigest(nextToken),
        REFRESH_TOKEN_TTL_SECONDS
      )) === 1
    );
  }

  async isAccessActive(userId: string, sessionId: string | undefined, _accessToken?: string) {
    if (!sessionId) return false;
    const current = await this.redis.get(this.sessionKey(userId));
    return current?.startsWith(sessionId + ':') === true;
  }

  async end(userId: string, sessionId: string) {
    await this.redis.eval(
      `
      local current = redis.call('GET', KEYS[1])
      local prefix = ARGV[1] .. ':'
      if current and string.sub(current, 1, string.len(prefix)) == prefix then redis.call('DEL', KEYS[1]) end
      return 1
    `,
      1,
      this.sessionKey(userId),
      sessionId
    );
  }
}
