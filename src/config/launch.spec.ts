import { corsOrigins, transportSecurity } from './launch';
import { describe, it, expect, jest, afterEach } from '@jest/globals';
import { Request, Response } from 'express';

describe('production transport boundary', () => {
  const original = { ...process.env };
  afterEach(() => { process.env = { ...original }; });

  it('requires explicit HTTPS origins and rejects wildcard configuration', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.CORS_ORIGINS;
    delete process.env.SOCKET_CORS_ORIGIN;
    delete process.env.RENDER_EXTERNAL_URL;
    delete process.env.RENDER_EXTERNAL_HOSTNAME;
    expect(() => corsOrigins()).toThrow();
    process.env.CORS_ORIGINS = '*';
    expect(() => corsOrigins()).toThrow();
    process.env.CORS_ORIGINS = 'https://app.example.com';
    expect(corsOrigins()).toEqual(['https://app.example.com']);
  });

  it('falls back to SOCKET_CORS_ORIGIN or Render hostname in production when CORS_ORIGINS is not set', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.CORS_ORIGINS;
    process.env.SOCKET_CORS_ORIGIN = 'https://socket.example.com';
    expect(corsOrigins()).toEqual(['https://socket.example.com']);

    delete process.env.SOCKET_CORS_ORIGIN;
    process.env.RENDER_EXTERNAL_HOSTNAME = 'qotes-server.onrender.com';
    expect(corsOrigins()).toEqual(['https://qotes-server.onrender.com']);
  });

  it('blocks insecure writes and untrusted browser origins before handlers run', () => {
    process.env.NODE_ENV = 'production';
    const response = { setHeader: jest.fn(), status: jest.fn().mockReturnThis(), json: jest.fn() };
    const next = jest.fn();
    const middleware = transportSecurity(['https://app.example.com']);
    middleware({ path: '/auth/login', method: 'POST', secure: false, headers: {} } as Request, response as unknown as Response, next);
    expect(response.status).toHaveBeenLastCalledWith(400);
    middleware({ path: '/auth/login', method: 'POST', secure: true, headers: { origin: 'https://evil.example' } } as Request, response as unknown as Response, next);
    expect(response.status).toHaveBeenLastCalledWith(403);
    expect(next).not.toHaveBeenCalled();
  });
});
