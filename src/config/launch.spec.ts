import { corsOrigins, transportSecurity } from './launch';
import { describe, it, expect, jest, afterEach } from '@jest/globals';
import { Request, Response } from 'express';

describe('production transport boundary', () => {
  const original = { ...process.env };
  afterEach(() => {
    process.env = { ...original };
  });

  it('normalizes origins, strips trailing slashes, and accepts wildcard configuration', () => {
    process.env.NODE_ENV = 'production';
    process.env.CORS_ORIGINS = 'https://app.example.com/, https://admin.example.com';
    expect(corsOrigins()).toEqual(['https://app.example.com', 'https://admin.example.com']);

    process.env.CORS_ORIGINS = '*';
    expect(corsOrigins()).toEqual(['*']);
  });

  it('falls back to SOCKET_CORS_ORIGIN, Render hostname, or wildcard in production', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.CORS_ORIGINS;
    process.env.SOCKET_CORS_ORIGIN = 'https://socket.example.com/';
    expect(corsOrigins()).toEqual(['https://socket.example.com']);

    delete process.env.SOCKET_CORS_ORIGIN;
    process.env.RENDER_EXTERNAL_HOSTNAME = 'qotes-server.onrender.com';
    expect(corsOrigins()).toEqual(['https://qotes-server.onrender.com']);

    delete process.env.RENDER_EXTERNAL_HOSTNAME;
    delete process.env.RENDER_EXTERNAL_URL;
    expect(corsOrigins()).toEqual(['*']);
  });

  it('blocks insecure writes and untrusted browser origins before handlers run', () => {
    process.env.NODE_ENV = 'production';
    const response = {
      setHeader: jest.fn(),
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };
    const next = jest.fn();
    const middleware = transportSecurity(['https://app.example.com']);

    // HTTP without x-forwarded-proto should be rejected with 400
    middleware(
      { path: '/auth/login', method: 'POST', secure: false, headers: {} } as Request,
      response as unknown as Response,
      next
    );
    expect(response.status).toHaveBeenLastCalledWith(400);

    // HTTP with x-forwarded-proto: https should pass the HTTPS check
    const forwardedNext = jest.fn();
    middleware(
      {
        path: '/auth/login',
        method: 'POST',
        secure: false,
        headers: { 'x-forwarded-proto': 'https', origin: 'https://app.example.com' },
      } as unknown as Request,
      response as unknown as Response,
      forwardedNext
    );
    expect(forwardedNext).toHaveBeenCalled();

    // Untrusted origin should be rejected with 403
    middleware(
      {
        path: '/auth/login',
        method: 'POST',
        secure: true,
        headers: { origin: 'https://evil.example' },
      } as Request,
      response as unknown as Response,
      next
    );
    expect(response.status).toHaveBeenLastCalledWith(403);

    // Wildcard should allow any browser origin
    const wildcardNext = jest.fn();
    const wildcardMiddleware = transportSecurity(['*']);
    wildcardMiddleware(
      {
        path: '/auth/login',
        method: 'POST',
        secure: true,
        headers: { origin: 'https://any-domain.example' },
      } as Request,
      response as unknown as Response,
      wildcardNext
    );
    expect(wildcardNext).toHaveBeenCalled();
  });
});
