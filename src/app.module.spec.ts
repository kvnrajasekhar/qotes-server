jest.mock('./modules/deletion/deletion.runner', () => ({ DeletionRunner: class {} }));
import Block from './models/block.model';
import { AdminService } from './modules/admin/admin.service';
import cookieParser from 'cookie-parser';
import { readdir } from 'fs/promises';
import { SafetyService } from './modules/safety/safety.service';
import { PreferencesService } from './modules/preferences/preferences.service';
import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
import { Global, INestApplication, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { getConnectionToken, MongooseModule } from '@nestjs/mongoose';
import { createConnection, Types } from 'mongoose';
import { JwtAuthGuard } from './modules/auth/guards/jwt-auth.guard';
import { AuthService } from './modules/auth/auth.service';
import { AuthSessionStore } from './modules/auth/auth-session.store';
import { JwtStrategy } from './modules/auth/strategies/jwt.strategy';
import { QuotesService } from './modules/quotes/quotes.service';
import { CollectionsService } from './modules/collections/collections.service';
import { UsersService } from './modules/users/users.service';
import { ReactionsService } from './modules/reactions/reactions.service';
import { FeedsService } from './modules/feeds/feeds.service';
import { SearchService } from './modules/search/search.service';
import { CommentsService } from './modules/comments/comments.service';
import { NotificationsService } from './modules/notifications/notifications.service';
import { createApiValidationPipe } from './shared/validation/api-validation.pipe';
import { HttpExceptionFilter } from './shared/filters/http-exception.filter';
import { redis } from './shared/utils/redis.utils';

jest.mock('./shared/utils/redis.utils', () => ({ redis: { eval: jest.fn(), disconnect: jest.fn() } }));
jest.mock('./infrastructure/kafka/config/kafka.config', () => ({ producer: {}, isKafkaConnected: () => false, disconnectKafka: jest.fn(async () => {}) }));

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
      app.use(cookieParser());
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
      'GET /safety/blocks',
      'GET /preferences/not-interested',
      'DELETE /preferences/not-interested/:id',
      'GET /notification',
      'GET /notification/unread-count',
      'POST /notification/push-token',
      'DELETE /notification/push-token',
      'POST /notification/read-all',
      'PATCH /notification/:id/read',
      'DELETE /notification/:id',
      'POST /safety/block/:userId',
      'DELETE /safety/block/:userId',
      'POST /safety/report',
      'DELETE /user/profile/me',
      'GET /user/u/:username',
      'GET /feed/discover',
      'GET /feed/global',
      'GET /feed',
      'POST /user/:id/follow',
      'POST /user/follow/:id',
      'GET /quote/:id',
      'POST /reaction/:quoteId/toggle',
      'GET /search',
      'GET /quotes/:quoteId/comments',
      'POST /quotes/:quoteId/comments',
      'GET /comments/:id/replies',
      'PATCH /comments/:id',
      'DELETE /comments/:id',
    ]));
    expect(Object.keys(connection.models)).toEqual(expect.arrayContaining([
      'User', 'Quote', 'Token', 'Follow', 'Collection', 'CollectionItem', 'Reaction', 'Comment',
      'Notification', 'PushToken', 'Block', 'UserContentPreference', 'Report', 'ReportStats',
    ]));
    expect(connection.models.model).toBeUndefined();
  });

  it('allows guest public reads, rejects invalid bearer tokens, and protects private reads and writes', async () => {
    jest.mocked(redis.eval).mockResolvedValue([1, 60000]);
    const id = '507f1f77bcf86cd799439011';
    const page = { quotes: [], pagination: { cursor: null, hasMore: false } };
    const feeds = jest.spyOn(app.get(FeedsService), 'getGlobalFeed').mockResolvedValue(page);
    const userFeed = jest.spyOn(app.get(FeedsService), 'getUserQuotes').mockResolvedValue(page);
    const quote = jest.spyOn(app.get(QuotesService), 'getQuoteById').mockResolvedValue({ _id: id, text: 'A public quote' } as never);
    const all = jest.spyOn(app.get(QuotesService), 'getAllQuotes').mockResolvedValue({ ...page, pagination: { ...page.pagination, total: 0 } });
    const base = await app.getUrl();
    try {
      for (const path of ['/feed', '/feed/global', '/feed/q/' + id, '/quote/' + id, '/quote'])
        expect((await fetch(base + path)).status).toBe(200);
      expect(feeds).toHaveBeenCalledWith(expect.objectContaining({ userId: undefined }));
      expect(userFeed).toHaveBeenCalledWith(expect.objectContaining({ targetUserId: id, viewerId: undefined }));
      expect(quote).toHaveBeenCalledWith(id, undefined);
      for (const path of ['/feed/following', '/feed/discover', '/quote/me'])
        expect((await fetch(base + path)).status).toBe(401);
      for (const [path, method] of [['/quote', 'POST'], ['/quote/' + id, 'PATCH'], ['/quote/' + id, 'DELETE']])
        expect((await fetch(base + path, { method })).status).toBe(401);
      for (const path of ['/feed', '/quote/' + id])
        expect((await fetch(base + path, { headers: { Authorization: 'Bearer invalid' } })).status).toBe(401);
    } finally { [feeds, userFeed, quote, all].forEach(spy => spy.mockRestore()); }
  });

  it('validates search and comment HTTP contracts and allows public reads', async () => {
    jest.mocked(redis.eval).mockResolvedValue([1, 59999]);
    const base = await app.getUrl();
    const quoteId = '507f1f77bcf86cd799439011';
    const page = { cursor: null, hasMore: false };
    const search = jest.spyOn(app.get(SearchService), 'search').mockResolvedValue({ type: 'quotes', items: [], pagination: page });
    const comments = jest.spyOn(app.get(CommentsService), 'list').mockResolvedValue({ comments: [], pagination: page });
    try {
      expect((await fetch(base + '/search?q=wisdom&type=quotes')).status).toBe(200);
      expect(search).toHaveBeenCalledWith(expect.objectContaining({ q: 'wisdom', type: 'quotes' }), undefined);
      for (const query of ['q=', 'q=words&type=invalid', 'q=words&limit=0', 'q=words&limit=101']) {
        expect((await fetch(base + '/search?' + query)).status).toBe(400);
      }
      expect((await fetch(base + '/quotes/' + quoteId + '/comments')).status).toBe(200);
      expect(comments).toHaveBeenCalled();
      expect((await fetch(base + '/quotes/' + quoteId + '/comments', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'Hello' })
      })).status).toBe(401);
      const auth = jest.spyOn(JwtAuthGuard.prototype, 'canActivate').mockImplementation(async (context: any) => {
        context.switchToHttp().getRequest().user = { id: quoteId, userId: quoteId };
        return true;
      });
      const create = jest.spyOn(app.get(CommentsService), 'create').mockResolvedValue({ _id: quoteId, text: 'Hello' });
      try {
        const post = (text: string) => fetch(base + '/quotes/' + quoteId + '/comments', {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'intent' },
          body: JSON.stringify({ text })
        });
        expect((await post('  Hello  ')).status).toBe(201);
        expect(create).toHaveBeenCalledWith(quoteId, quoteId, expect.objectContaining({ text: 'Hello' }), 'intent');
        expect((await post('   ')).status).toBe(400);
        expect((await post('x'.repeat(2001))).status).toBe(400);
      } finally {
        auth.mockRestore();
        create.mockRestore();
      }
    } finally {
      search.mockRestore();
      comments.mockRestore();
    }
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
      jest.spyOn(app.get(UsersService), 'setFollow').mockResolvedValue({} as any),
      jest.spyOn(app.get(ReactionsService), 'toggleReaction').mockResolvedValue({} as any),
      jest.spyOn(app.get(SafetyService), 'setBlock').mockResolvedValue({} as any),
      jest.spyOn(app.get(SafetyService), 'report').mockResolvedValue({} as any),
      jest.spyOn(app.get(PreferencesService), 'savePreference').mockResolvedValue({} as any),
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
        ['/quote', 10, { text: 'A valid sample quote' }],
        ['/collections/default/items', 20, { quoteId: '507f1f77bcf86cd799439011' }],
        ['/user/follow/target', 20, { followed: true }],
        ['/reaction/quote/toggle', 20, { type: 'clap' }],
        ['/safety/block/507f1f77bcf86cd799439011', 20, {}],
        ['/safety/report', 10, { targetType: 'quote', targetId: '507f1f77bcf86cd799439011', reason: 'Spam' }],
        ['/preferences/not-interested', 10, { type: 'QUOTE', targetId: '507f1f77bcf86cd799439011' }],
      ] as const) {
        for (let attempt = 0; attempt <= limit; attempt++) {
          const route = path === '/user/follow/target' && attempt % 2 === 0
            ? '/user/target/follow'
            : path;
          const response = await fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'test-intent' }, body: JSON.stringify(body) });
          if (attempt === limit) {
            expect(response.status).toBe(429);
            expect(response.headers.get('Retry-After')).toBe('60');
            expect(await response.json()).toMatchObject({ success: false, errors: [], meta: { retryAfter: 60 } });
          } else {
            await response.text();
            expect(response.status).toBe(path === '/auth/login' ? 401 : path === '/quote' || path.includes('/collections') || path === '/safety/report' || path === '/preferences/not-interested' ? 201 : 200);
          }
        }
      }
    } finally {
      spies.forEach(spy => spy.mockRestore());
    }
  }, 30000);

  it('validates feed and quote inputs while accepting canonical and legacy client requests', async () => {
    const userId = '507f1f77bcf86cd799439011';
    const auth = jest.spyOn(JwtAuthGuard.prototype, 'canActivate').mockImplementation(async (context: any) => {
      context.switchToHttp().getRequest().user = { id: userId, userId };
      return true;
    });
    jest.mocked(redis.eval).mockResolvedValue([1, 60000]);
    const page = { quotes: [], pagination: { cursor: null, hasMore: false } };
    const feeds = jest.spyOn(app.get(FeedsService), 'getGlobalFeed').mockResolvedValue(page);
    const quoteService = app.get(QuotesService);
    const create = jest.spyOn(quoteService, 'createQuote').mockResolvedValue({} as never);
    const quotes = jest.spyOn(quoteService, 'getAllQuotes').mockResolvedValue({
      ...page, pagination: { ...page.pagination, total: 0 },
    });
    const profile = jest.spyOn(app.get(UsersService), 'updateUserProfile').mockResolvedValue({} as never);
    const preference = jest.spyOn(app.get(UsersService), 'updatePreferences').mockResolvedValue({
      categories: [], hashtags: [], authors: [],
    });
    const base = await app.getUrl();
    const write = (path: string, body: unknown, method = 'POST') => fetch(base + path, {
      method, body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test' },
    });
    try {
      for (const path of ['/feed', '/feed/global']) {
        expect((await fetch(base + path + '?limit=50&category=Wisdom', { headers: { Authorization: 'Bearer test' } })).status).toBe(200);
      }
      expect(feeds).toHaveBeenCalledWith(expect.objectContaining({ limit: 50, category: 'Wisdom' }));
      for (const limit of ['51', '0', '1.5']) {
        expect((await fetch(base + '/feed/global?limit=' + limit)).status).toBe(400);
      }
      expect((await fetch(base + '/quote?limit=100&cursor=next', { headers: { Authorization: 'Bearer test' } })).status).toBe(200);
      expect(quotes).toHaveBeenCalledWith(userId, 'next', 100);
      expect((await write('/quote', { text: 'too short' })).status).toBe(400);
      expect((await write('/quote', { text: 'a'.repeat(501) })).status).toBe(400);
      for (const isRequote of [false, undefined]) {
        expect((await write('/quote', { text: 'Original quote text', isRequote, parentQuoteId: userId })).status).toBe(400);
      }
      expect((await write('/quote', { isRequote: true, text: 'Yes' })).status).toBe(400);
      expect((await write('/quote', { text: 'Original quote text', parentQuoteId: null })).status).toBe(201);
      expect((await write('/quote', { text: 'Original quote text', hashtags: ['a', 'b', 'c', 'd', 'e', 'f'] })).status).toBe(400);
      expect((await write('/quote', { isRequote: true, parentQuoteId: userId, text: 'Yes' })).status).toBe(201);
      expect(create).toHaveBeenCalledWith(expect.objectContaining({ text: 'Yes', isRequote: true }));
      expect((await write('/user/profile/me', { bio: 'Updated bio', email: 'new@example.com' }, 'PATCH')).status).toBe(200);
      expect(profile).toHaveBeenCalledWith(userId, expect.objectContaining({ bio: 'Updated bio', email: 'new@example.com' }));
      expect((await write('/user/' + userId + '/preferences', { hashtags: [] })).status).toBe(200);
      expect(preference).toHaveBeenCalledWith(userId, expect.objectContaining({ hashtags: [] }));
      expect((await write('/safety/report', { targetType: 'quote', targetId: 'invalid' })).status).toBe(400);
    } finally {
      [auth, feeds, create, quotes, profile, preference].forEach(spy => spy.mockRestore());
    }
  });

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
    const token = jwtService.sign({ userId, sid: 'session', username: 'alice', cv: 0 });
    const { iat, exp } = jwtService.decode<{ iat: number; exp: number }>(token);
    expect(exp - iat).toBe(900);
    const user = { _id: userId, username: 'alice', isBanned: true, credentialVersion: 0 };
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
      user.credentialVersion = 1;
      await checkHttp();
      await expect(socket.authenticateSocket(token)).rejects.toThrow('Access token has been revoked');
      user.credentialVersion = 0;
      accessActive.mockResolvedValue(false);
      await checkHttp();
      await expect(socket.authenticateSocket(token)).rejects.toThrow('Access token has been revoked');
    } finally {
      userLookup.mockRestore();
      accessActive.mockRestore();
    }
  });
  it('rejects unbounded pages and follow bodies before calling services', async () => {
    const auth = jest.spyOn(JwtAuthGuard.prototype, 'canActivate').mockImplementation(async (context: any) => {
      context.switchToHttp().getRequest().user = { id: '507f1f77bcf86cd799439011', userId: '507f1f77bcf86cd799439011' }; return true;
    });
    jest.mocked(redis.eval).mockResolvedValue([1, 60000]);
    const follow = jest.spyOn(app.get(UsersService), 'setFollow').mockResolvedValue({ followed: true, message: 'Followed', followerCount: 1, followingCount: 1 });
    try {
      const base = await app.getUrl();
      for (const route of ['/user/suggested/public', '/user/me/followers', '/user/me/following', '/user/507f1f77bcf86cd799439011/requotes', '/notification']) {
        for (const limit of ['0', '51', '1.5', '2oops', 'Infinity', '']) {
          const response = await fetch(base + route + '?limit=' + limit);
          expect([route, limit, response.status]).toEqual([route, limit, 400]);
          await response.text();
        }
      }
      for (const route of ['/preferences/not-interested', '/safety/blocks', '/notification']) {
        const response = await fetch(base + route + '?cursor=' + 'x'.repeat(513));
        expect(response.status).toBe(400); await response.text();
      }
      const invalidUnread = await fetch(base + '/notification?unreadOnly=yes');
      expect(invalidUnread.status).toBe(400); await invalidUnread.text();
      for (const body of [{}, { followed: 'true' }, { followed: 1 }, { followed: null }]) {
        const response = await fetch(base + '/user/507f1f77bcf86cd799439012/follow', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        expect(response.status).toBe(400); await response.text();
      }
      expect(follow).not.toHaveBeenCalled();
      const valid = await fetch(base + '/user/follow/507f1f77bcf86cd799439012', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ followed: true }) });
      expect(valid.status).toBe(200); await valid.text();
      expect(follow).toHaveBeenCalledWith('507f1f77bcf86cd799439011', '507f1f77bcf86cd799439012', true);
      const preferences = await fetch(base + '/user/507f1f77bcf86cd799439011/preferences', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ categories: Array.from({ length: 51 }, (_, i) => String(i)) }) });
      expect(preferences.status).toBe(400); await preferences.text();
    } finally { auth.mockRestore(); follow.mockRestore(); }
  });

  it('validates multipart avatars, cleans rejected files, and throttles avatar attempts', async () => {
    const auth = jest.spyOn(JwtAuthGuard.prototype, 'canActivate').mockImplementation(async (context: any) => {
      context.switchToHttp().getRequest().user = { id: '507f1f77bcf86cd799439011', userId: '507f1f77bcf86cd799439011' }; return true;
    });
    jest.mocked(redis.eval).mockResolvedValue([1, 60000]);
    try {
      const base = await app.getUrl();
      const before = await readdir('./uploads');
      for (const [type, bytes, field, expected] of [
        ['image/svg+xml', Buffer.from('<svg/>'), 'avatar', 400],
        ['image/png', Buffer.from('spoofed image'), 'avatar', 400],
        ['image/png', Buffer.alloc(5 * 1024 * 1024 + 1), 'avatar', 413],
        ['image/png', Buffer.from('image'), 'unexpected', 400],
      ] as const) {
        const form = new FormData(); form.append(field, new Blob([bytes], { type }), 'avatar.png');
        const response = await fetch(base + '/user/avatar', { method: 'PUT', body: form });
        expect([type, field, response.status]).toEqual([type, field, expected]); await response.text();
      }
      const signup = new FormData(); signup.append('avatar', new Blob([Buffer.from('image')], { type: 'image/png' }), 'avatar.png');
      const rejected = await fetch(base + '/auth/signup', { method: 'POST', body: signup });
      expect(rejected.status).toBe(400); await rejected.text();
      expect(await readdir('./uploads')).toEqual(before);
      let attempts = 0;
      jest.mocked(redis.eval).mockImplementation(async () => [++attempts, 3600000]);
      for (let attempt = 0; attempt < 6; attempt++) {
        const response = await fetch(base + '/user/avatar', { method: 'PUT' });
        expect(response.status).toBe(attempt === 5 ? 429 : 400);
        if (attempt === 5) expect(response.headers.get('Retry-After')).toBe('3600');
        await response.text();
      }
    } finally { auth.mockRestore(); }
  }, 30000);

  it('sets and clears the configured refresh cookie consistently without exposing tokens to web clients', async () => {
    const original = { ...process.env };
    const auth = jest.spyOn(JwtAuthGuard.prototype, 'canActivate').mockImplementation(async (context: any) => {
      context.switchToHttp().getRequest().user = { id: 'viewer', userId: 'viewer' }; return true;
    });
    const login = jest.spyOn(app.get(AuthService), 'login').mockResolvedValue({ accessToken: 'access', refreshToken: 'refresh', userId: new Types.ObjectId() });
    const refresh = jest.spyOn(app.get(AuthService), 'refreshAccessToken').mockResolvedValue({ accessToken: 'access-2', refreshToken: 'refresh-2' });
    const logout = jest.spyOn(app.get(AuthService), 'logout').mockResolvedValue(undefined);
    jest.mocked(redis.eval).mockResolvedValue([1, 60000]);
    try {
      process.env.NODE_ENV = 'production';
      process.env.CORS_ORIGINS = 'https://app.example.com';
      const base = await app.getUrl();
      for (const mode of ['same-site', 'cross-site']) {
        process.env.WEB_AUTH_COOKIE_MODE = mode;
        for (const [path, body] of [
          ['/auth/login', { identifier: 'alice', password: 'password' }],
          ['/auth/refresh', { refreshToken: 'refresh' }],
          ['/auth/logout', {}],
        ] as const) {
          const response = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test' }, body: JSON.stringify(body) });
          expect(response.status).toBe(200);
          const cookie = response.headers.get('set-cookie') ?? '';
          expect(cookie).toContain('HttpOnly');
          expect(cookie).toContain('Secure');
          expect(cookie).toContain(mode === 'cross-site' ? 'SameSite=None' : 'SameSite=Lax');
          expect(cookie).toContain('Path=/');
          expect(cookie).not.toContain('Domain=');
          if (path === '/auth/logout') expect(cookie).toContain('Expires=Thu, 01 Jan 1970');
          const result = await response.json() as { data?: { refreshToken?: string } };
          expect(result.data?.refreshToken).toBeUndefined();
        }
      }
    } finally { process.env = { ...original }; [auth, login, refresh, logout].forEach(spy => spy.mockRestore()); }
  });

  it('supports native-only production auth without CORS and rejects unconfigured cookie auth before mutating sessions', async () => {
    const original = { ...process.env };
    const service = app.get(AuthService);
    const login = jest.spyOn(service, 'login').mockResolvedValue({ accessToken: 'access', refreshToken: 'refresh', userId: new Types.ObjectId() });
    const refresh = jest.spyOn(service, 'refreshAccessToken').mockResolvedValue({ accessToken: 'access-2', refreshToken: 'refresh-2' });
    jest.mocked(redis.eval).mockResolvedValue([1, 60000]);
    try {
      process.env.NODE_ENV = 'production';
      delete process.env.CORS_ORIGINS;
      const base = await app.getUrl();
      for (const mode of [undefined, 'native-only']) {
        if (mode) process.env.WEB_AUTH_COOKIE_MODE = mode;
        else delete process.env.WEB_AUTH_COOKIE_MODE;
        login.mockClear(); refresh.mockClear();
        for (const [path, body] of [
          ['/auth/login', { identifier: 'alice', password: 'password' }],
          ['/auth/refresh', { refreshToken: 'refresh' }],
        ] as const) {
          const response = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
          expect(response.status).toBe(503);
          expect(response.headers.get('set-cookie')).toBeNull();
          await response.text();
        }
        expect(login).not.toHaveBeenCalled();
        expect(refresh).not.toHaveBeenCalled();
        for (const [path, body, expected] of [
          ['/auth/login', { identifier: 'alice', password: 'password' }, 'refresh'],
          ['/auth/refresh', { refreshToken: 'refresh' }, 'refresh-2'],
        ] as const) {
          const response = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Client-Platform': 'native', Cookie: 'refreshToken=stale-cookie' }, body: JSON.stringify(body) });
          expect(response.status).toBe(200);
          expect(response.headers.get('set-cookie')).toBeNull();
          expect(await response.json()).toMatchObject({ data: { refreshToken: expected } });
        }
        expect(refresh).toHaveBeenCalledWith('refresh');
        const cookieOnly = await fetch(base + '/auth/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Client-Platform': 'native', Cookie: 'refreshToken=stale-cookie' }, body: '{}' });
        expect(cookieOnly.status).toBe(401); await cookieOnly.text();
        expect(refresh).toHaveBeenCalledTimes(1);
      }
    } finally { process.env = { ...original }; login.mockRestore(); refresh.mockRestore(); }
  });

  it('reads Activity and its unread count through the actual registered block model', async () => {
    const viewer = new Types.ObjectId();
    const blocked = new Types.ObjectId();
    const hiddenQuote = new Types.ObjectId();
    const hiddenComment = new Types.ObjectId();
    const query = (rows: unknown[]) => {
      const q = { select: () => q, session: () => q, populate: () => q, sort: () => q, limit: () => q, lean: async () => rows };
      return q;
    };
    const notices = connection.model('Notification');
    const count = jest.spyOn(notices, 'countDocuments').mockResolvedValue(0 as never);
    const find = jest.spyOn(notices, 'find').mockReturnValue(query([]) as never);
    const spies = [
      count, find,
      jest.spyOn(connection.model('User'), 'find').mockReturnValue(query([]) as never),
      jest.spyOn(connection.model('Block'), 'find').mockReturnValue(query([{ blocker: viewer, blocked }]) as never),
      jest.spyOn(connection.model('Quote'), 'distinct').mockResolvedValue([hiddenQuote] as never),
      jest.spyOn(connection.model('Comment'), 'distinct').mockResolvedValue([hiddenComment] as never),
      jest.spyOn(JwtAuthGuard.prototype, 'canActivate').mockImplementation(async (context: any) => {
        context.switchToHttp().getRequest().user = { id: String(viewer), userId: String(viewer) }; return true;
      }),
    ];
    jest.mocked(redis.eval).mockResolvedValue([1, 60000]);
    try {
      const base = await app.getUrl();
      const unread = await fetch(base + '/notification/unread-count');
      expect(unread.status).toBe(200);
      expect(await unread.json()).toMatchObject({ data: { unreadCount: 0 } });
      const activity = await fetch(base + '/notification');
      expect(activity.status).toBe(200);
      expect(await activity.json()).toMatchObject({ data: { notifications: [], pagination: { cursor: null, hasMore: false } } });
      expect(find.mock.calls as unknown as unknown[][]).toContainEqual([expect.objectContaining({ sender: { $nin: [blocked] }, $nor: expect.arrayContaining([{ referenceType: 'Quote', referenceId: { $in: [hiddenQuote] } }]) })]);
      expect((find.mock.calls as unknown as unknown[][])[0][0]).toMatchObject({ sender: { $nin: [blocked] } });
      expect(connection.model(Block.modelName).collection.name).toBe('blocks');
      expect(Block.collection.name).toBe('blocks');
    } finally { spies.forEach(spy => spy.mockRestore()); }
  });

  it('protects owner moderation routes and validates decisions and comment reports', async () => {
    const owner = '507f1f77bcf86cd799439011', peer = '507f1f77bcf86cd799439012';
    const oldOwner = process.env.MODERATION_OWNER_ID;
    const active = jest.spyOn(app.get(AuthSessionStore), 'isAccessActive').mockResolvedValue(true);
    const lookup = jest.spyOn(connection.model('User'), 'findById').mockImplementation((id: unknown) => ({
      select: () => ({ lean: async () => ({ _id: String(id), username: 'fixture', credentialVersion: 0, isBanned: false }) }),
    }) as never);
    const queue = jest.spyOn(app.get(AdminService), 'reportQueue').mockResolvedValue({ cases: [], pagination: { cursor: null, hasMore: false } } as never);
    const decide = jest.spyOn(app.get(AdminService), 'decide').mockResolvedValue({ status: 'RESOLVED', action: {} } as never);
    const report = jest.spyOn(app.get(SafetyService), 'report').mockResolvedValue({ reportId: owner, status: 'PENDING' } as never);
    jest.mocked(redis.eval).mockResolvedValue([1, 60000]);
    const base = await app.getUrl();
    const headers = (id: string) => ({ 'Content-Type': 'application/json', Authorization: 'Bearer ' + app.get(JwtService).sign({ userId: id, sid: 'session', cv: 0 }) });
    try {
      process.env.MODERATION_OWNER_ID = owner;
      expect((await fetch(base + '/admin/reports')).status).toBe(401);
      expect((await fetch(base + '/admin/reports', { headers: headers(peer) })).status).toBe(403);
      delete process.env.MODERATION_OWNER_ID;
      expect((await fetch(base + '/admin/reports', { headers: headers(owner) })).status).toBe(403);
      process.env.MODERATION_OWNER_ID = owner;
      expect((await fetch(base + '/admin/reports?limit=1&status=RESOLVED', { headers: headers(owner) })).status).toBe(200);
      expect(queue).toHaveBeenCalledWith(expect.objectContaining({ limit: 1, status: 'RESOLVED' }));
      jest.mocked(redis.eval).mockResolvedValueOnce([31, 60000]);
      expect((await fetch(base + '/admin/reports', { headers: headers(owner) })).status).toBe(429);
      expect((await fetch(base + '/admin/reports?limit=51', { headers: headers(owner) })).status).toBe(400);
      for (const body of [{ action: 'HIDE_QUOTE', reason: ' ' }, { action: 'UNKNOWN', reason: 'Review' }, { action: 'DISMISS', reason: 'Review', actor: peer }]) {
        expect((await fetch(base + '/admin/reports/' + owner + '/decision', { method: 'POST', headers: headers(owner), body: JSON.stringify(body) })).status).toBe(400);
      }
      expect(decide).not.toHaveBeenCalled();
      expect((await fetch(base + '/admin/reports/' + owner + '/decision', { method: 'POST', headers: headers(owner), body: JSON.stringify({ action: 'DISMISS', reason: 'Reviewed' }) })).status).toBe(200);
      expect(decide).toHaveBeenCalledWith(owner, owner, expect.objectContaining({ action: 'DISMISS', reason: 'Reviewed' }));
      expect((await fetch(base + '/safety/report', { method: 'POST', headers: headers(peer), body: JSON.stringify({ targetType: 'comment', targetId: owner, reason: 'Abuse' }) })).status).toBe(201);
      expect(report).toHaveBeenCalledWith(peer, expect.objectContaining({ targetType: 'comment' }));
      expect(connection.model('ModerationAction').schema.path('reason')).toBeDefined();
    } finally {
      [active, lookup, queue, decide, report].forEach(spy => spy.mockRestore());
      if (oldOwner === undefined) delete process.env.MODERATION_OWNER_ID; else process.env.MODERATION_OWNER_ID = oldOwner;
    }
  });

  it('makes Idempotency-Key optional on reaction toggle and validates push-token endpoints', async () => {
    const userId = '507f1f77bcf86cd799439011';
    const auth = jest.spyOn(JwtAuthGuard.prototype, 'canActivate').mockImplementation(async (context: any) => {
      context.switchToHttp().getRequest().user = { id: userId, userId };
      return true;
    });
    const toggle = jest.spyOn(app.get(ReactionsService), 'toggleReaction').mockResolvedValue({ action: 'added' } as never);
    const notifications = app.get(NotificationsService);
    const register = jest.spyOn(notifications, 'registerPushToken').mockResolvedValue({ token: 'ExponentPushToken[123]', platform: 'android' });
    const remove = jest.spyOn(notifications, 'removePushToken').mockResolvedValue({ removed: true });
    jest.mocked(redis.eval).mockResolvedValue([1, 60000]);
    try {
      const base = await app.getUrl();
      const withoutKey = await fetch(base + '/reaction/' + userId + '/toggle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'clap' }),
      });
      expect(withoutKey.status).toBe(200);
      expect(toggle).toHaveBeenCalledWith(userId, userId, 'clap', undefined);

      const shortKey = await fetch(base + '/reaction/' + userId + '/toggle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'short' },
        body: JSON.stringify({ type: 'clap' }),
      });
      expect(shortKey.status).toBe(400);

      const badPlatform = await fetch(base + '/notification/push-token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: 'ExponentPushToken[123]', platform: 'web' }),
      });
      expect(badPlatform.status).toBe(400);

      const goodRegister = await fetch(base + '/notification/push-token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: 'ExponentPushToken[123]', platform: 'android' }),
      });
      expect(goodRegister.status).toBe(200);
      expect(register).toHaveBeenCalledWith(userId, 'ExponentPushToken[123]', 'android');

      const goodRemove = await fetch(base + '/notification/push-token', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: 'ExponentPushToken[123]' }),
      });
      expect(goodRemove.status).toBe(200);
      expect(remove).toHaveBeenCalledWith(userId, 'ExponentPushToken[123]');
    } finally {
      [auth, toggle, register, remove].forEach(spy => spy.mockRestore());
    }
  });

});
