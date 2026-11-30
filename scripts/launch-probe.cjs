// Read-only checks. Never send credentials to an origin supplied by a response.
const { writeFileSync } = require('node:fs');
const https = require('node:https');
const base = new URL(process.argv[2]);
if (base.protocol !== 'https:') throw new Error('HTTPS base URL required');
const paths = [
  '/health',
  '/ready',
  '/metrics',
  '/system/health',
  '/system/ready',
  '/.well-known/apple-app-site-association',
  '/.well-known/assetlinks.json',
  '/privacy',
  '/terms',
  '/community-guidelines',
  '/support',
  '/account-deletion',
];
async function check(path, method = 'GET', headers = {}) {
  return new Promise(resolve => {
    const start = Date.now();
    const req = https.request(new URL(path, base), { method, headers, timeout: 25000 }, res => {
      let body = '';
      res.on('data', chunk => {
        if (body.length < 32768) body += chunk;
      });
      res.on('end', () => {
        let ready;
        try {
          ready = JSON.parse(body)?.data?.ready;
        } catch {}
        resolve({
          path,
          method,
          status: res.statusCode,
          milliseconds: Date.now() - start,
          contentType: res.headers['content-type'],
          hsts: res.headers['strict-transport-security'] || null,
          allowedOrigin: res.headers['access-control-allow-origin'] || null,
          ready,
        });
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', err => resolve({ path, method, error: err.code || err.message }));
    req.end();
  });
}
(async () => {
  const checks = await Promise.all(paths.map(path => check(path)));
  checks.push(
    await check('/auth/login', 'OPTIONS', {
      Origin: 'https://untrusted.invalid',
      'Access-Control-Request-Method': 'POST',
    })
  );
  const evidence = {
    checkedAt: new Date().toISOString(),
    base: base.origin,
    checks,
    note: 'Read-only live probes; not a load test, restore drill, email delivery test, or authentication test.',
  };
  writeFileSync('docs/operations/live-launch-probe.json', JSON.stringify(evidence, null, 2) + '\n');
  console.log(JSON.stringify(evidence, null, 2));
})().catch(() => {
  console.error('Launch probe failed');
  process.exitCode = 1;
});
