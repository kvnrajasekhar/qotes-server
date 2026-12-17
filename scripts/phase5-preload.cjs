// Used only by disposable local containers; never included in the runtime image.
const http = require('node:http');
const { performance } = require('node:perf_hooks');
const { fixtureEnvironmentMatches, initializeModelIndexes } = require('./phase5-core.cjs');
const run = process.env.PHASE5_RUN_ID;
if (!fixtureEnvironmentMatches(process.env))
  throw Error('Phase 5 preload requires an isolated run');
let mailAttempts = 0,
  mailAccepted = 0;
const started = Date.now();
global.fetch = async (input, options) => {
  const url = new URL(String(input));
  if (url.href !== 'https://api.brevo.com/v3/smtp/email')
    throw Error('External fetch blocked in local release fixture');
  const message = JSON.parse(options.body);
  if (!message.to?.every(row => row.email.endsWith('@example.test')))
    throw Error('Only synthetic mailboxes are allowed');
  mailAttempts++;
  await new Promise(resolve => setTimeout(resolve, 5000));
  mailAccepted++;
  return new Response(JSON.stringify({ messageId: 'synthetic-local-acceptance' }), { status: 201 });
};
const server = http.createServer(async (req, res) => {
  if (req.headers.authorization !== 'Bearer ' + process.env.PHASE5_METRICS_TOKEN) {
    res.writeHead(401).end();
    return;
  }
  res.setHeader('content-type', 'application/json');
  if (req.url === '/indexes') {
    try {
      const mongoose = require(require.resolve('mongoose', { paths: [process.cwd()] }));
      const models = await initializeModelIndexes(mongoose.connections);
      res.end(JSON.stringify({ run, models, indexesReady: true }));
    } catch {
      res.writeHead(503).end(JSON.stringify({ indexesReady: false }));
    }
    return;
  }
  res.end(
    JSON.stringify({
      run,
      startedAt: new Date(started).toISOString(),
      uptimeSeconds: process.uptime(),
      node: process.version,
      memory: process.memoryUsage(),
      cpu: process.cpuUsage(),
      eventLoop: performance.eventLoopUtilization(),
      mailAttempts,
      mailAccepted,
    })
  );
});
server.listen(3334, '0.0.0.0');
server.unref();
process.once('SIGTERM', () => server.close());
process.once('SIGINT', () => server.close());
