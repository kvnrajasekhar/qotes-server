import { Express } from 'express';
import { resolve } from 'path';

// Mount only reviewed launch assets; never expose an arbitrary filesystem directory.
export function mountLaunchPages(app: Express) {
  const files: Record<string, [string, string]> = {
    '/.well-known/apple-app-site-association': ['apple-app-site-association', 'application/json'],
    '/.well-known/assetlinks.json': ['assetlinks.json', 'application/json'],
    '/privacy': ['privacy.html', 'text/html'],
    '/terms': ['terms.html', 'text/html'],
    '/community-guidelines': ['community-guidelines.html', 'text/html'],
    '/support': ['support.html', 'text/html'],
    '/account-deletion': ['account-deletion.html', 'text/html'],
  };
  for (const [route, [file, contentType]] of Object.entries(files)) {
    app.get(route, (_req, res) => {
      const unavailable = () =>
        res.status(503).json({
          success: false,
          statusCode: 503,
          message: 'Launch asset is not configured',
          errors: [],
        });
      const directory = process.env.LAUNCH_PUBLIC_DIR || resolve(process.cwd(), 'public', 'launch');
      res.type(contentType).sendFile(resolve(directory, file), error => {
        if (error && !res.headersSent) unavailable();
      });
    });
  }
}
