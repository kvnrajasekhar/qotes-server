import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
import { Global, INestApplication, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { getConnectionToken, MongooseModule } from '@nestjs/mongoose';
import { createConnection } from 'mongoose';
import { JwtAuthGuard } from './modules/auth/guards/jwt-auth.guard';
import { AuthService } from './modules/auth/auth.service';
import { AuthSessionStore } from './modules/auth/auth-session.store';
import { JwtStrategy } from './modules/auth/strategies/jwt.strategy';
import { QuotesService } from './modules/quotes/quotes.service';
import { CollectionsService } from './modules/collections/collections.service';
import { UsersService } from './modules/users/users.service';
import { ReactionsService } from './modules/reactions/reactions.service';
import { createApiValidationPipe } from './shared/validation/api-validation.pipe';
import { HttpExceptionFilter } from './shared/filters/http-exception.filter';
import { redis } from './shared/utils/redis.utils';

jest.mock('./shared/utils/redis.utils', () => ({ redis: { eval: jest.fn() } }));
jest.mock('./infrastructure/kafka/config/kafka.config', () => ({ producer: {}, isKafkaConnected: () => false }));

const connection = createConnection();

@Global()
@Module({
  providers: [{ provide: getConnectionToken(), useValue: connection }],
  exports: [getConnectionToken()],
})
class DisconnectedDatabaseModule {}

describe('AppModule route wiring', () => {
  let app: INestApplication;
  const originalJwtSecret = process.env.JWT_SECRET;

  beforeAll(async () => {
    process.env.JWT_SECRET = 'app-module-test-secret';
    const database = jest.spyOn(MongooseModule, 'forRoot').mockReturnValue({
      module: DisconnectedDatabaseModule,
    });
    try {
      const { AppModule } = await import('./app.module');
      app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
      app.useGlobalPipes(createApiValidationPipe());
      app.useGlobalFilters(new HttpExceptionFilter());
      await app.listen(0, '127.0.0.1');
    } finally {
      database.mockRestore();
    }
  });

  afterAll(async () => {
    await app?.close();
    await connection.close();
    if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalJwtSecret;
  });

  it('registers the feature routes and resolves the models used by account deletion', () => {
    const express = app.getHttpAdapter().getInstance();
    const router = express._router ?? express.router;
    const routes = router.stack.flatMap(({ route }) =>
      route ? Object.keys(route.methods).map(method => method.toUpperCase() + ' ' + route.path) : []
    );

    expect(routes).toEqual(expect.arrayContaining([
      'GET /collections',
      'GET /collections/:id/items',
      'POST /collections/:id/items',
      'DELETE /collections/:id/items/:quoteId',
      'POST /safety/block/:userId',
      'DELETE /safety/block/:userId',
      'POST /safety/report',
      'DELETE /user/profile/me',
      'GET /user/u/:username',
      'GET /feed/discover',
      'GET /quote/:id',
      'POST /reaction/:quoteId/toggle',
    ]));
    expect(Object.keys(connection.models)).toEqual(expect.arrayContaining([
      'User', 'Quote', 'Token', 'Follow', 'Collection', 'CollectionItem', 'Reaction', 'Comment',
      'Notification', 'Block', 'UserContentPreference', 'Report', 'ReportStats',
    ]));
    expect(connection.models.model).toBeUndefined();
  });

  it('enforces auth and feature write rate limits over HTTP', async () => {
    const attempts = new Map<string, number>();
    jest.mocked(redis.eval).mockImplementation(async (...args: unknown[]) => {
      const cacheKey = String(args[2]);
      const count = (attempts.get(cacheKey) ?? 0) + 1;
      attempts.set(cacheKey, count);
      return [count, 59999];
    });
    const authenticate = async (context: any) => {
      context.switchToHttp().getRequest().user = { id: 'viewer', userId: 'viewer' };
      return true;
    };
    const spies = [
      jest.spyOn(JwtAuthGuard.prototype, 'canActivate').mockImplementation(authenticate),
      jest.spyOn(app.get(AuthService), 'login').mockResolvedValue(null),
      jest.spyOn(app.get(QuotesService), 'createQuote').mockResolvedValue({} as any),
      jest.spyOn(app.get(CollectionsService), 'addItem').mockResolvedValue({} as any),
      jest.spyOn(app.get(UsersService), 'toggleFollow').mockResolvedValue({} as any),
      jest.spyOn(app.get(ReactionsService), 'toggleReaction').mockResolvedValue({} as any),
    ];
    try {
      const base = await app.getUrl();
      const readiness = await fetch(base + '/ready');
      expect(readiness.status).toBe(503);
      const metrics = await fetch(base + '/metrics');
      expect(metrics.status).toBe(200);
      expect(await metrics.text()).toContain('# HELP qotes_http_requests_total');
      for (const [path, limit, body] of [
        ['/auth/login', 5, { identifier: 'test', password: 'test' }],
        ['/quote', 10, { text: 'A quote' }],
        ['/collections/default/items', 20, { quoteId: 'quote' }],
        ['/user/follow/target', 20, {}],
        ['/reaction/quote/toggle', 20, { type: 'clap' }],
      ] as const) {
        for (let attempt = 0; attempt <= limit; attempt++) {
          const response = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'test-intent' }, body: JSON.stringify(body) });
          if (attempt === limit) {
            expect(response.status).toBe(429);
            expect(response.headers.get('Retry-After')).toBe('60');
            expect(await response.json()).toMatchObject({ success: false, errors: [], meta: { retryAfter: 60 } });
          } else {
            await response.text();
            expect(response.status).toBe(path === '/auth/login' ? 401 : path === '/quote' || path.includes('/collections') ? 201 : 200);
          }
        }
      }
    } finally {
      spies.forEach(spy => spy.mockRestore());
    }
  }, 30000);

  it('requires a bearer token for logout and formats signup validation and unexpected errors', async () => {
    jest.mocked(redis.eval).mockResolvedValue([1, 60000]);
    const base = await app.getUrl();
    const post = (path: string, body: unknown) => fetch(base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const logout = await post('/auth/logout', {});
    expect(logout.status).toBe(401);
    expect(await logout.json()).toMatchObject({ success: false, errors: [] });

    const badSignup = await post('/auth/signup', { email: 'bad' });
    expect(badSignup.status).toBe(400);
    expect(await badSignup.json()).toMatchObject({
      success: false,
      message: 'Validation failed',
      errors: expect.arrayContaining([{ field: 'email', message: expect.any(String) }]),
    });

    const multipart = new FormData();
    multipart.set('username', 'alice');
    multipart.set('email', 'bad-email');
    multipart.set('password', 'longenough');
    const badMultipart = await fetch(base + '/auth/signup', { method: 'POST', body: multipart });
    expect(badMultipart.status).toBe(400);
    expect(await badMultipart.json()).toMatchObject({
      errors: expect.arrayContaining([{ field: 'email', message: expect.any(String) }]),
    });

    const signup = jest.spyOn(app.get(AuthService), 'saveUser').mockRejectedValue(new Error('private details'));
    try {
      const failedSignup = await post('/auth/signup', {
        username: 'alice',
        email: 'alice@example.com',
        password: 'verysecret',
      });
      expect(failedSignup.status).toBe(500);
      expect(await failedSignup.json()).toEqual({
        success: false, statusCode: 500, message: 'Internal server error', errors: [],
      });
    } finally {
      signup.mockRestore();
    }
  });

  it('shares ban and revocation checks between both HTTP guard entry points and Socket.IO', async () => {
    const userId = '507f1f77bcf86cd799439011';
    const jwtService = app.get(JwtService);
    const token = jwtService.sign({ userId, sid: 'session', username: 'alice' });
    const { iat, exp } = jwtService.decode<{ iat: number; exp: number }>(token);
    expect(exp - iat).toBe(900);
    const user = { _id: userId, username: 'alice', isBanned: true };
    const userLookup = jest.spyOn(connection.model('User'), 'findById').mockReturnValue({
      select: () => ({ lean: async () => user }),
    } as never);
    const accessActive = jest.spyOn(app.get(AuthSessionStore), 'isAccessActive').mockResolvedValue(true);
    try {
      const base = await app.getUrl();
      const headers = { Authorization: `Bearer ${token}` };
      const checkHttp = async () => {
        for (const path of ['/feed', '/user/profile/me']) {
          const result = await fetch(base + path, { headers });
          expect(result.status).toBe(401);
          await result.text();
        }
      };
      const socket = app.get(JwtStrategy);
      await checkHttp();
      await expect(socket.authenticateSocket(token)).rejects.toThrow('User account is suspended');
      user.isBanned = false;
      await expect(socket.authenticateSocket(token)).resolves.toMatchObject({ userId });
      accessActive.mockResolvedValue(false);
      await checkHttp();
      await expect(socket.authenticateSocket(token)).rejects.toThrow('Access token has been revoked');
    } finally {
      userLookup.mockRestore();
      accessActive.mockRestore();
    }
  });
});
