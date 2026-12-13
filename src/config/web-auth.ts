import type { CookieOptions } from 'express';
import { corsOrigins } from './launch';

export function refreshCookieOptions(): CookieOptions {
  const mode = process.env.WEB_AUTH_COOKIE_MODE || 'same-site';
  if (!['same-site', 'cross-site'].includes(mode)) {
    throw new Error('WEB_AUTH_COOKIE_MODE must be same-site or cross-site');
  }
  const crossSite = mode === 'cross-site';
  if (crossSite || process.env.NODE_ENV === 'production') {
    const origins = corsOrigins();
    if (
      !process.env.CORS_ORIGINS?.trim() ||
      origins.some(origin => {
        try {
          return new URL(origin).protocol !== 'https:' || new URL(origin).origin !== origin;
        } catch {
          return true;
        }
      })
    ) {
      throw new Error('Web authentication requires explicit HTTPS CORS_ORIGINS without wildcards');
    }
  }
  return {
    httpOnly: true,
    secure: crossSite || process.env.NODE_ENV === 'production',
    sameSite: crossSite ? 'none' : 'lax',
    path: '/',
  };
}
