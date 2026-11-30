import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
import { Global, INestApplication, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { getConnectionToken, MongooseModule } from '@nestjs/mongoose';
import { createConnection } from 'mongoose';
import { AuthGuard } from './shared/guards/auth.guard';
import { JwtAuthGuard } from './modules/auth/guards/jwt-auth.guard';
import { AuthService } from './modules/auth/auth.service';
import { QuotesService } from './modules/quotes/quotes.service';
import { CollectionsService } from './modules/collections/collections.service';
import { UsersService } from './modules/users/users.service';
import { ReactionsService } from './modules/reactions/reactions.service';

jest.mock('./shared/utils/redis.utils', () => ({ redis: {} }));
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

  beforeAll(async () => {
    const database = jest.spyOn(MongooseModule, 'forRoot').mockReturnValue({
      module: DisconnectedDatabaseModule,
    });
    try {
      const { AppModule } = await import('./app.module');
      app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
      await app.init();
    } finally {
      database.mockRestore();
    }
  });

  afterAll(async () => {
    await app?.close();
    await connection.close();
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
    const authenticate = async (context: any) => {
      context.switchToHttp().getRequest().user = { id: 'viewer', userId: 'viewer' };
      return true;
    };
    const spies = [
      jest.spyOn(AuthGuard.prototype, 'canActivate').mockImplementation(authenticate),
      jest.spyOn(JwtAuthGuard.prototype, 'canActivate').mockImplementation(authenticate),
      jest.spyOn(app.get(AuthService), 'login').mockResolvedValue(null),
      jest.spyOn(app.get(QuotesService), 'createQuote').mockResolvedValue({} as any),
      jest.spyOn(app.get(CollectionsService), 'addItem').mockResolvedValue({} as any),
      jest.spyOn(app.get(UsersService), 'toggleFollow').mockResolvedValue({} as any),
      jest.spyOn(app.get(ReactionsService), 'toggleReaction').mockResolvedValue({} as any),
    ];
    try {
      await app.listen(0, '127.0.0.1');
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
          await response.text();
          if (attempt === limit) expect(response.status).toBe(429);
          else expect(response.status).toBe(path === '/auth/login' ? 401 : path === '/quote' || path.includes('/collections') ? 201 : 200);
        }
      }
    } finally {
      spies.forEach(spy => spy.mockRestore());
    }
  }, 30000);
});
