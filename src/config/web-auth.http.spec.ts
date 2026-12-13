import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import express from 'express';
import cors from 'cors';
import { Server } from 'http';
import { AddressInfo } from 'net';
import { transportSecurity } from './launch';

describe('cross-site cookie HTTP boundary', () => {
  let server: Server;
  let base: string;
  const original = { ...process.env };
  beforeAll(async () => {
    process.env.NODE_ENV = 'production';
    process.env.WEB_AUTH_COOKIE_MODE = 'cross-site';
    const app = express();
    const origins = ['https://app.example.com'];
    app.use(transportSecurity(origins));
    app.use(cors({ origin: origins, credentials: true, allowedHeaders: ['Content-Type', 'X-Client-Platform'] }));
    app.post('/auth/refresh', (_req, res) => res.json({ ok: true }));
    server = await new Promise<Server>(resolve => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
    base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  });
  afterAll(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    process.env = { ...original };
  });

  it('allows credentialed preflight only for the configured origin', async () => {
    const allowed = await fetch(base + '/auth/refresh', { method: 'OPTIONS', headers: {
      Origin: 'https://app.example.com', 'X-Forwarded-Proto': 'https', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type',
    } });
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get('Access-Control-Allow-Origin')).toBe('https://app.example.com');
    expect(allowed.headers.get('Access-Control-Allow-Credentials')).toBe('true');
    const denied = await fetch(base + '/auth/refresh', { method: 'OPTIONS', headers: { Origin: 'https://evil.example', 'X-Forwarded-Proto': 'https', 'Access-Control-Request-Method': 'POST' } });
    expect(denied.headers.get('Access-Control-Allow-Origin')).toBeNull();
    await denied.text();
  });

  it('blocks hostile or originless cookie POSTs before the handler but accepts trusted and native POSTs', async () => {
    for (const origin of [undefined, 'null', 'https://evil.example', 'https://app.example.com']) {
      const response = await fetch(base + '/auth/refresh', { method: 'POST', headers: {
        'X-Forwarded-Proto': 'https', Cookie: 'refreshToken=test', ...(origin ? { Origin: origin } : {}),
      } });
      expect(response.status).toBe(origin === 'https://app.example.com' ? 200 : 403);
      await response.text();
    }
    const native = await fetch(base + '/auth/refresh', { method: 'POST', headers: { 'X-Forwarded-Proto': 'https', 'X-Client-Platform': 'native' } });
    expect(native.status).toBe(200);
    await native.text();
  });
});
