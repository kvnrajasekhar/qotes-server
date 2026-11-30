import { NextFunction, Request, Response } from 'express';

export function corsOrigins(): string[] {
  const renderOrigin =
    process.env.RENDER_EXTERNAL_URL ||
    (process.env.RENDER_EXTERNAL_HOSTNAME ? `https://${process.env.RENDER_EXTERNAL_HOSTNAME}` : '');

  const origins = (
    process.env.CORS_ORIGINS ||
    process.env.SOCKET_CORS_ORIGIN ||
    renderOrigin ||
    (process.env.NODE_ENV === 'production' ? '' : 'http://localhost:8081')
  )
    .split(',')
    .map(value => value.trim())
    .filter(Boolean);
  if (!origins.length) throw new Error('CORS_ORIGINS is required in production');
  for (const origin of origins) {
    const url = new URL(origin);
    if (
      url.origin !== origin ||
      (process.env.NODE_ENV === 'production' &&
        (url.protocol !== 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
    ) {
      throw new Error('CORS_ORIGINS must contain exact HTTPS origins in production');
    }
  }
  return origins;
}

export function transportSecurity(origins: string[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    if (process.env.NODE_ENV === 'production') {
      if (req.secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
      else if (!['/health', '/ready', '/system/health', '/system/ready'].includes(req.path)) {
        res
          .status(400)
          .json({ success: false, statusCode: 400, message: 'HTTPS is required', errors: [] });
        return;
      }
    }
    if (
      !['GET', 'HEAD', 'OPTIONS'].includes(req.method) &&
      req.headers.origin &&
      !origins.includes(req.headers.origin)
    ) {
      res
        .status(403)
        .json({ success: false, statusCode: 403, message: 'Origin is not allowed', errors: [] });
      return;
    }
    next();
  };
}
