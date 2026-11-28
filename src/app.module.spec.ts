import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
import { Global, INestApplication, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { getConnectionToken, MongooseModule } from '@nestjs/mongoose';
import { createConnection } from 'mongoose';

jest.mock('./shared/utils/redis.utils', () => ({ redis: {} }));
jest.mock('./infrastructure/kafka/config/kafka.config', () => ({ producer: {} }));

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
});
