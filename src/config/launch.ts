import { NextFunction, Request, Response } from 'express';

export function corsOrigins(): string[] {
  const renderOrigin =
    process.env.RENDER_EXTERNAL_URL ||
    (process.env.RENDER_EXTERNAL_HOSTNAME ? `https://${process.env.RENDER_EXTERNAL_HOSTNAME}` : '');

  const raw =
    process.env.CORS_ORIGINS ||
    process.env.SOCKET_CORS_ORIGIN ||
    renderOrigin ||
    (process.env.NODE_ENV === 'production' ? '*' : 'http://localhost:8081');

  const list = raw
    .split(',')
    .map(value => value.trim())
    .filter(Boolean);

  const origins: string[] = [];
  for (const item of list) {
    if (item === '*') {
      origins.push('*');
      continue;
    }
    try {
      const url = new URL(item);
      origins.push(url.origin);
    } catch {
      origins.push(item.replace(/\/+$/, ''));
    }
  }

  return origins.length ? origins : ['*'];
}

export function transportSecurity(origins: string[]) {
  const allowAll = origins.includes('*');

  return (req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');

    if (process.env.NODE_ENV === 'production') {
      const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
      if (isHttps) {
        res.setHeader('Strict-Transport-Security', 'max-age=31536000');
      } else if (!['/health', '/ready', '/system/health', '/system/ready'].includes(req.path)) {
        res
          .status(400)
          .json({ success: false, statusCode: 400, message: 'HTTPS is required', errors: [] });
        return;
      }
    }

    const cookieWrite =
      !['GET', 'HEAD', 'OPTIONS'].includes(req.method) &&
      /(?:^|;\s*)refreshToken=/.test(req.headers.cookie || '');
    if (process.env.WEB_AUTH_COOKIE_MODE === 'cross-site' && cookieWrite && !req.headers.origin) {
      res.status(403).json({
        success: false,
        statusCode: 403,
        message: 'Origin is required for cookie-authenticated writes',
        errors: [],
      });
      return;
    }

    if (
      !['GET', 'HEAD', 'OPTIONS'].includes(req.method) &&
      req.headers.origin &&
      !allowAll &&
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
