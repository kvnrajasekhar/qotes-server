import type { CookieOptions } from 'express';
import { corsOrigins } from './launch';

export function webAuthCookieMode(): 'native-only' | 'same-site' | 'cross-site' {
  const mode =
    process.env.WEB_AUTH_COOKIE_MODE ||
    (process.env.NODE_ENV === 'production' && !process.env.CORS_ORIGINS?.trim()
      ? 'native-only'
      : 'same-site');
  if (mode !== 'native-only' && mode !== 'same-site' && mode !== 'cross-site') {
    throw new Error('WEB_AUTH_COOKIE_MODE must be native-only, same-site or cross-site');
  }
  return mode;
}

export function refreshCookieOptions(): CookieOptions {
  const mode = webAuthCookieMode();
  const crossSite = mode === 'cross-site';
  if (mode !== 'native-only' && (crossSite || process.env.NODE_ENV === 'production')) {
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
