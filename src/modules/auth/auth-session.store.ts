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

  private revokedKey(userId: string, accessToken: string) {
    return `qotes:auth:{${userId}}:revoked:${tokenDigest(accessToken)}`;
  }

  async start(userId: string, sessionId: string, refreshToken: string) {
    await this.redis.set(
      this.sessionKey(userId),
      `${sessionId}:${tokenDigest(refreshToken)}`,
      'EX',
      REFRESH_TOKEN_TTL_SECONDS
    );
  }

  async rotate(
    userId: string,
    sessionId: string,
    presentedToken: string,
    nextToken: string,
    allowLegacyImport: boolean
  ) {
    const result = await this.redis.eval(
      `
      local current = redis.call('GET', KEYS[1])
      if current ~= ARGV[1] and (current or ARGV[4] ~= '1') then return 0 end
      redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])
      return 1
      `,
      1,
      this.sessionKey(userId),
      `${sessionId}:${tokenDigest(presentedToken)}`,
      `${sessionId}:${tokenDigest(nextToken)}`,
      REFRESH_TOKEN_TTL_SECONDS,
      allowLegacyImport ? '1' : '0'
    );
    return result === 1;
  }

  async isAccessActive(userId: string, sessionId: string | undefined, accessToken: string) {
    if (sessionId) {
      const current = await this.redis.get(this.sessionKey(userId));
      return current?.startsWith(`${sessionId}:`) === true;
    }
    return (await this.redis.exists(this.revokedKey(userId, accessToken))) === 0;
  }

  async end(
    userId: string,
    sessionId: string | undefined,
    accessToken: string,
    accessTtlSeconds: number,
    legacySessionId?: string
  ) {
    // Keep a tombstone until any old MongoDB refresh token has expired.
    await this.redis.eval(
      `
      local current = redis.call('GET', KEYS[1])
      local prefix = ARGV[1] .. ':'
      if (current and string.sub(current, 1, string.len(prefix)) == prefix)
        or (not current and ARGV[4] == '1') then
        redis.call('SET', KEYS[1], 'revoked', 'EX', ARGV[2])
      end
      if tonumber(ARGV[3]) > 0 then
        redis.call('SET', KEYS[2], '1', 'EX', ARGV[3])
      end
      return 1
      `,
      2,
      this.sessionKey(userId),
      this.revokedKey(userId, accessToken),
      sessionId ?? legacySessionId ?? '',
      REFRESH_TOKEN_TTL_SECONDS,
      accessTtlSeconds,
      sessionId ? '0' : '1'
    );
  }

  async endAll(userId: string) {
    await this.redis.set(this.sessionKey(userId), 'revoked', 'EX', REFRESH_TOKEN_TTL_SECONDS);
  }
}
