import { afterEach, describe, expect, it, jest } from '@jest/globals';
import type { Request, Response } from 'express';
import { refreshCookieOptions, webAuthCookieMode } from './web-auth';
import { transportSecurity } from './launch';

const original = { ...process.env };
afterEach(() => { process.env = { ...original }; });
describe('web refresh hosting contract', () => {
  it('allows production native-only startup without a frontend origin', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.CORS_ORIGINS;
    delete process.env.WEB_AUTH_COOKIE_MODE;
    expect(webAuthCookieMode()).toBe('native-only');
    expect(() => refreshCookieOptions()).not.toThrow();
    process.env.CORS_ORIGINS = 'https://app.example.com';
    expect(webAuthCookieMode()).toBe('same-site');
    process.env.WEB_AUTH_COOKIE_MODE = 'native-only';
    process.env.CORS_ORIGINS = '*';
    expect(() => refreshCookieOptions()).not.toThrow();
    expect(webAuthCookieMode()).toBe('native-only');
  });
  it('defaults local development to host-only HttpOnly Lax cookies', () => {
    process.env.NODE_ENV = 'development';
    delete process.env.WEB_AUTH_COOKIE_MODE;
    expect(refreshCookieOptions()).toEqual({ httpOnly: true, secure: false, sameSite: 'lax', path: '/' });
  });

  it('requires explicit HTTPS browser origins in production and rejects unsafe cross-site setups', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.CORS_ORIGINS;
    process.env.WEB_AUTH_COOKIE_MODE = 'same-site';
    expect(() => refreshCookieOptions()).toThrow('explicit HTTPS');
    process.env.WEB_AUTH_COOKIE_MODE = 'cross-site';
    for (const origins of ['*', 'null', 'http://app.example.com']) {
      process.env.CORS_ORIGINS = origins;
      expect(() => refreshCookieOptions()).toThrow('explicit HTTPS');
    }
    process.env.CORS_ORIGINS = 'https://app.example.com';
    expect(refreshCookieOptions()).toMatchObject({ httpOnly: true, secure: true, sameSite: 'none' });
    process.env.WEB_AUTH_COOKIE_MODE = 'typo';
    expect(() => refreshCookieOptions()).toThrow('same-site or cross-site');
  });

  it('rejects originless/cross-origin cookie writes while preserving trusted browser and native requests', () => {
    process.env.NODE_ENV = 'production';
    process.env.WEB_AUTH_COOKIE_MODE = 'cross-site';
    const middleware = transportSecurity(['https://app.example.com']);
    const res = { setHeader: jest.fn(), status: jest.fn().mockReturnThis(), json: jest.fn() };
    for (const origin of [undefined, 'null', 'https://evil.example']) {
      const next = jest.fn();
      middleware({ method: 'POST', path: '/auth/refresh', secure: true, headers: { cookie: 'refreshToken=secret', origin } } as Request, res as unknown as Response, next);
      expect(res.status).toHaveBeenLastCalledWith(403);
      expect(next).not.toHaveBeenCalled();
    }
    for (const headers of [{ origin: 'https://app.example.com', cookie: 'refreshToken=secret' }, { 'x-client-platform': 'native' }]) {
      const next = jest.fn();
      middleware({ method: 'POST', path: '/auth/refresh', secure: true, headers } as Request, res as unknown as Response, next);
      expect(next).toHaveBeenCalledTimes(1);
    }
  });
});
