// Creates its own loopback-only resources. There is intentionally no live API/URI option.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomBytes, createHash } = require('node:crypto');
const { MongoClient, ObjectId } = require('mongoose').mongo;
const Redis = require('ioredis');
const { Queue } = require('bullmq');
const {
  pause,
  workload,
  digest,
  ownedResource,
  qualifies,
  redisRestoreMatches,
  gracefulExit,
  availableLoopbackPort,
} = require('./phase5-core.cjs');
const { seed, correctness, mongoFingerprint, redisFingerprint } = require('./phase5-fixtures.cjs');

const root = path.resolve(__dirname, '..');
const cancellation = new AbortController();
let cleaningUp = false;
async function command(binary, args, options = {}) {
  const { acceptedExitCodes = [0], ...spawnOptions } = options;
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, {
      cwd: root,
      windowsHide: true,
      signal: cleaningUp ? undefined : cancellation.signal,
      timeout: binary === 'docker' && args[0] === 'build' ? 600000 : 300000,
      ...spawnOptions,
    });
    let stdout = '',
      stderr = '';
    child.stdout.on('data', chunk => {
      stdout = (stdout + chunk).slice(-4 * 1024 * 1024);
    });
    child.stderr.on('data', chunk => {
      stderr = (stderr + chunk).slice(-4 * 1024 * 1024);
    });
    child.on('error', reject);
    child.on('close', code =>
      acceptedExitCodes.includes(code)
        ? resolve(
            (binary === 'docker' && args[0] === 'logs' ? stdout + '\n' + stderr : stdout).trim()
          )
        : reject(
            Object.assign(new Error(binary + ' ' + args[0] + ' failed'), {
              diagnostic: stderr || stdout,
            })
          )
    );
  });
}
const docker = (...args) => command('docker', args);
async function waitFor(label, check, milliseconds = 60000) {
  const until = Date.now() + milliseconds;
  while (Date.now() < until) {
    cancellation.signal.throwIfAborted();
    try {
      const result = await check();
      if (result) return result;
    } catch {
      /* retry only until the deadline */
    }
    await pause(500);
  }
  throw Error('Deadline exceeded: ' + label);
}
async function inspect(name) {
  return JSON.parse(await docker('inspect', name))[0];
}
function port(info, number) {
  return Number(info.NetworkSettings.Ports[number + '/tcp'][0].HostPort);
}
function sourceFingerprint() {
  const hash = createHash('sha256');
  function visit(directory) {
    for (const entry of fs
      .readdirSync(directory, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name))) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(file);
      else {
        hash.update(path.relative(root, file));
        hash.update(fs.readFileSync(file));
      }
    }
  }
  visit(path.join(root, 'src'));
  visit(path.join(root, 'scripts'));
  for (const name of [
    'Dockerfile',
    '.dockerignore',
    'package.json',
    'package-lock.json',
    'tsconfig.json',
  ])
    hash.update(fs.readFileSync(path.join(root, name)));
  return hash.digest('hex');
}

async function main() {
  const cancel = () => cancellation.abort(new Error('Local release checks interrupted'));
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  const args = process.argv.slice(2);
  if (args.some(arg => !/^--seconds=\d+$/.test(arg)))
    throw Error('Usage: node scripts/phase5-local.cjs [--seconds=15]');
  const seconds = Number(args[0]?.split('=')[1] ?? 15);
  if (seconds < 5 || seconds > 60) throw Error('Stage duration must be 5–60 seconds');
  const run = randomBytes(6).toString('hex'),
    prefix = 'qotes-p5-' + run + '-';
  const out = path.join(root, 'docs', 'operations', 'phase5', run);
  fs.mkdirSync(out, { recursive: true });
  const fixtureCode = path.join(out, 'fixture');
  fs.mkdirSync(fixtureCode);
  for (const name of ['phase5-core.cjs', 'phase5-preload.cjs'])
    fs.copyFileSync(path.join(__dirname, name), path.join(fixtureCode, name));
  const report = {
    schemaVersion: 1,
    run,
    startedAt: new Date().toISOString(),
    scope: 'disposable local Docker baseline; not Render capacity',
    source: {
      commit: await command('git', ['rev-parse', 'HEAD']),
      worktreeDirty: Boolean(await command('git', ['status', '--porcelain'])),
      sha256: sourceFingerprint(),
    },
    host: {
      platform: process.platform,
      architecture: process.arch,
      node: process.version,
      logicalCpus: os.cpus().length,
      memoryBytes: os.totalmem(),
    },
    limits: {
      api: { cpus: 1, memoryMiB: 512 },
      worker: { cpus: 1, memoryMiB: 256 },
      mongodb: { cpus: 1, memoryMiB: 768 },
      redis: { cpus: 0.5, memoryMiB: 128 },
    },
    assumptions: [
      'native auth over simulated TLS-termination headers; real TLS/cookies not measured',
      'synthetic data and unique virtual proxy client IPs',
      'Brevo acceptance stub waits five seconds; no real email',
      'private Docker bridge with loopback published ports; same-host dependencies and load generator; no WAN costs',
    ],
    stages: [],
    checks: {},
    supportedProductionCapacity: null,
    releaseReady: false,
  };
  const save = () =>
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  const mark = label => {
    console.log(JSON.stringify({ run, phase: label }));
    save();
  };
  const names = [],
    network = prefix + 'network',
    image = prefix + 'image';
  const clients = [];
  let queue, redis, mongo, db, api, worker, apiUrl, apiTelemetry, workerTelemetry;
  const password = randomBytes(24).toString('hex'),
    metricsToken = randomBytes(24).toString('hex'),
    jwtSecret = randomBytes(32).toString('hex');
  const authHeaders = actor => ({
    'content-type': 'application/json',
    'x-client-platform': 'native',
    'x-forwarded-proto': 'https',
    'x-forwarded-for': '198.18.' + Math.floor(actor / 250) + '.' + (1 + (actor % 250)),
  });
  async function request(url, method = 'GET', data, actor = 0, token) {
    const response = await fetch(url, {
      method,
      headers: {
        connection: 'close',
        ...authHeaders(actor),
        ...(token && { authorization: 'Bearer ' + token }),
        ...(method === 'POST' && { 'idempotency-key': randomBytes(16).toString('hex') }),
      },
      body: data === undefined ? undefined : JSON.stringify(data),
      redirect: 'error',
      signal: AbortSignal.any([AbortSignal.timeout(15000), cancellation.signal]),
    });
    const body = response.status === 204 ? null : await response.json();
    return { status: response.status, body };
  }
  async function telemetry(url) {
    const response = await fetch(url, {
      headers: { connection: 'close', authorization: 'Bearer ' + metricsToken },
      redirect: 'error',
      signal: AbortSignal.any([AbortSignal.timeout(3000), cancellation.signal]),
    });
    if (response.status !== 200) throw Error('Telemetry unavailable');
    const body = await response.json();
    if (body.run !== run) throw Error('Wrong fixture identity');
    return body;
  }
  async function startContainer(name, imageId, extra = [], cmd = []) {
    // Docker reassigns empty host ports on restart. Pin a free loopback port instead.
    for (let n = 0; n < extra.length; n++) {
      if (extra[n] === '-p' && /^127\.0\.0\.1::\d+$/.test(extra[n + 1]))
        extra[n + 1] = extra[n + 1].replace('::', ':' + (await availableLoopbackPort()) + ':');
    }
    names.push(name);
    await docker(
      'run',
      '-d',
      '--name',
      name,
      '--label',
      'qotes.phase5.run=' + run,
      '--network',
      network,
      ...extra,
      imageId,
      ...cmd
    );
    return inspect(name);
  }
  const env = (mongoName, redisName) => ({
    NODE_ENV: 'production',
    PORT: '3000',
    TRUST_PROXY: 'uniquelocal',
    WEB_AUTH_COOKIE_MODE: 'native-only',
    CORS_ORIGINS: 'https://phase5.invalid',
    ENABLE_KAFKA: 'false',
    NOTIFICATIONS_ENABLED: 'true',
    ENABLE_FILE_LOGGING: 'false',
    MONGO_URI:
      'mongodb://' +
      mongoName +
      ':27017/qotes_bench_' +
      run +
      '?replicaSet=phase5&directConnection=true',
    REDIS_URL: 'redis://' + redisName + ':6379',
    JWT_SECRET: jwtSecret,
    REFRESH_SECRET: jwtSecret,
    EMAIL: 'sender@example.test',
    BREVO_API_KEY: 'synthetic-not-a-real-api-key',
    LOCALHOST: 'https://phase5.invalid',
    PHASE5_RUN_ID: run,
    PHASE5_METRICS_TOKEN: metricsToken,
  });
  async function startApp(name, role, mongoName, redisName, imageId) {
    return startContainer(
      name,
      imageId,
      [
        '--cpus',
        '1',
        '--memory',
        role === 'api' ? '512m' : '256m',
        '-p',
        '127.0.0.1::3334',
        ...(role === 'api' ? ['-p', '127.0.0.1::3000'] : []),
        '--mount',
        'type=bind,source=' + fixtureCode + ',target=/phase5,readonly',
        ...Object.entries(env(mongoName, redisName)).flatMap(([key, value]) => [
          '-e',
          key + '=' + value,
        ]),
      ],
      [
        'node',
        '--require',
        '/phase5/phase5-preload.cjs',
        role === 'api' ? 'dist/main.js' : 'dist/workers/notification.worker.js',
      ]
    );
  }
  async function stop(name, timeout = 20) {
    const began = Date.now();
    await docker('stop', '--time', String(timeout), name);
    const state = (await inspect(name)).State;
    const result = {
      passed: gracefulExit(state),
      container: name,
      milliseconds: Date.now() - began,
      exitCode: state.ExitCode,
      oomKilled: state.OOMKilled,
    };
    if (!result.passed)
      throw Object.assign(Error('Container failed graceful shutdown'), { shutdown: result });
    return result;
  }
  async function queueSample() {
    const counts = await queue.getJobCounts('waiting', 'active', 'delayed', 'failed', 'completed');
    const oldest = (await queue.getWaiting(0, 0))[0];
    return { counts, oldestWaitingMs: oldest ? Date.now() - oldest.timestamp : 0 };
  }
  try {
    mark('production-dependency-audit');
    try {
      const raw = await command(
        process.platform === 'win32' ? process.env.ComSpec : 'npm',
        process.platform === 'win32'
          ? ['/d', '/s', '/c', 'npm audit --omit=dev --json']
          : ['audit', '--omit=dev', '--json'],
        { acceptedExitCodes: [0, 1], timeout: 30000 }
      );
      const audit = JSON.parse(raw);
      if (!audit.metadata?.vulnerabilities) throw Error('Audit data unavailable');
      fs.writeFileSync(path.join(out, 'dependency-audit.json'), raw);
      report.dependencyAudit = {
        checkedAt: new Date().toISOString(),
        lockfileSha256: createHash('sha256')
          .update(fs.readFileSync(path.join(root, 'package-lock.json')))
          .digest('hex'),
        counts: audit.metadata.vulnerabilities,
        passed: audit.metadata.vulnerabilities.total === 0,
      };
    } catch {
      report.dependencyAudit = {
        passed: false,
        status: 'unavailable; repeat audit before release',
      };
    }
    mark('build-production-image');
    report.docker = JSON.parse(await docker('version', '--format', '{{json .Server}}'));
    // Keep only version data; no daemon configuration or credentials enter the evidence.
    report.docker = {
      version: report.docker.Version,
      os: report.docker.Os,
      architecture: report.docker.Arch,
    };
    await docker(
      'build',
      '--label',
      'qotes.phase5.run=' + run,
      '--label',
      'qotes.phase5.source=' + report.source.sha256,
      '-t',
      image,
      root
    );
    const imageInfo = JSON.parse(await docker('image', 'inspect', image))[0];
    report.image = { id: imageInfo.Id, source: imageInfo.Config.Labels['qotes.phase5.source'] };
    await docker('network', 'create', '--label', 'qotes.phase5.run=' + run, network);
    const mongoName = prefix + 'mongo',
      redisName = prefix + 'redis';
    const mongoInfo = await startContainer(
      mongoName,
      'mongo:8.0',
      ['--cpus', '1', '--memory', '768m', '-p', '127.0.0.1::27017'],
      ['mongod', '--replSet', 'phase5', '--bind_ip_all']
    );
    const redisInfo = await startContainer(
      redisName,
      'redis:7.4',
      ['--cpus', '.5', '--memory', '128m', '-p', '127.0.0.1::6379'],
      [
        'redis-server',
        '--appendonly',
        'yes',
        '--appendfsync',
        'everysec',
        '--maxmemory-policy',
        'noeviction',
      ]
    );
    report.dependencies = {
      mongoImage: mongoInfo.Image,
      redisImage: redisInfo.Image,
      redisPersistence:
        'AOF appendfsync everysec / noeviction; up to one second loss window on abrupt storage failure',
    };
    await waitFor('mongosh startup', async () =>
      (
        await docker(
          'exec',
          mongoName,
          'mongosh',
          '--quiet',
          '--eval',
          'db.adminCommand({ping:1}).ok'
        )
      ).includes('1')
    );
    await docker(
      'exec',
      mongoName,
      'mongosh',
      '--quiet',
      '--eval',
      'rs.initiate({_id:"phase5",members:[{_id:0,host:"' + mongoName + ':27017"}]})'
    );
    const mongoUri =
      'mongodb://127.0.0.1:' +
      port(mongoInfo, 27017) +
      '/qotes_bench_' +
      run +
      '?replicaSet=phase5&directConnection=true';
    mongo = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 3000 });
    clients.push(mongo);
    await waitFor('MongoDB primary', async () => {
      await mongo.connect();
      return (await mongo.db().admin().command({ hello: 1 })).isWritablePrimary;
    });
    db = mongo.db();
    redis = new Redis(port(redisInfo, 6379), '127.0.0.1', {
      maxRetriesPerRequest: 1,
      connectTimeout: 3000,
    });
    redis.on('error', () => {});
    clients.push(redis);
    await waitFor('Redis', async () => (await redis.ping()) === 'PONG');
    queue = new Queue('quote-notifications-queue', { connection: redis });
    queue.on('error', () => {});
    mark('seed-synthetic-data');
    const fixtures = await seed(db, run, password);
    report.dataset = fixtures.dataset;
    api = prefix + 'api';
    worker = prefix + 'worker';
    const apiInfo = await startApp(api, 'api', mongoName, redisName, imageInfo.Id);
    const workerInfo = await startApp(worker, 'worker', mongoName, redisName, imageInfo.Id);
    apiUrl = 'http://127.0.0.1:' + port(apiInfo, 3000);
    apiTelemetry = 'http://127.0.0.1:' + port(apiInfo, 3334);
    workerTelemetry = 'http://127.0.0.1:' + port(workerInfo, 3334);
    const startupAt = Date.now();
    await waitFor(
      'API readiness',
      async () => (await request(apiUrl + '/ready')).status === 200,
      600000
    );
    await waitFor('worker telemetry', () => telemetry(workerTelemetry), 600000);
    report.coldReadinessMilliseconds = Date.now() - startupAt;
    mark('wait-for-application-indexes');
    // The real worker opens MongoDB lazily on its first job.
    await queue.add(
      'phase5-index-warmup',
      {
        type: 'password-recovery',
        email: fixtures.actors[39].email,
      },
      { removeOnComplete: true }
    );
    const indexStart = Date.now();
    await waitFor('API indexes', () => telemetry(apiTelemetry + '/indexes'), 600000);
    await waitFor('worker indexes', () => telemetry(workerTelemetry + '/indexes'), 600000);
    report.indexInitializationMilliseconds = Date.now() - indexStart;
    const tokens = [];
    for (const [index, actor] of fixtures.actors.entries()) {
      const response = await request(
        apiUrl + '/auth/login',
        'POST',
        { identifier: actor.username, password },
        index
      );
      if (response.status !== 200 || !response.body?.data?.accessToken)
        throw Error('Synthetic login failed with status ' + response.status);
      tokens.push(response.body.data.accessToken);
    }
    report.initialCorrectness = await correctness(db);
    if (!report.initialCorrectness.passed) throw Error('Invalid fixture counters');
    report.runtime = {
      api: await telemetry(apiTelemetry),
      worker: await telemetry(workerTelemetry),
    };
    const operations = [
      'global',
      'global',
      'following',
      'search',
      'post',
      'reaction',
      'reaction',
      'comment',
      'follow',
    ];
    let sequence = 0;
    const execute = async () => {
      const current = sequence++,
        actor = current % tokens.length,
        operation = operations[current % operations.length];
      const token = tokens[actor],
        hot = fixtures.hot;
      let route,
        method = 'GET',
        body;
      if (operation === 'global') route = '/feed/global?limit=20';
      if (operation === 'following') route = '/feed/following?limit=20';
      if (operation === 'search') route = '/search?q=benchmark&type=quotes&limit=20';
      if (operation === 'post') {
        route = '/quote';
        method = 'POST';
        body = {
          text:
            'benchmark ' +
            Array.from({ length: 8 }, () => randomBytes(5).toString('hex')).join(' '),
          hashtags: ['benchmark'],
        };
      }
      if (operation === 'reaction') {
        route = '/reaction/' + hot + '/toggle';
        method = 'POST';
        body = { type: 'clap' };
      }
      if (operation === 'comment') {
        route = '/quote/' + hot + '/comments';
        method = 'POST';
        body = { text: 'Synthetic benchmark ' + randomBytes(10).toString('hex') };
      }
      if (operation === 'follow') {
        route = '/user/' + fixtures.actors[(actor + 1) % tokens.length].id + '/follow';
        method = 'POST';
        body = { followed: true };
      }
      const response = await request(apiUrl + route, method, body, actor, token),
        data = response.body?.data;
      let valid = response.status >= 200 && response.status < 300;
      if (valid && ['global', 'following'].includes(operation)) valid = Array.isArray(data?.quotes);
      if (valid && operation === 'search') valid = Array.isArray(data?.items);
      if (valid && ['post', 'comment'].includes(operation)) valid = Boolean(data?._id);
      if (valid && operation === 'reaction')
        valid =
          data?.total ===
          Object.values(data?.breakdown ?? {}).reduce((sum, value) => sum + value, 0);
      if (valid && operation === 'follow') valid = data?.followed === true;
      return { operation, status: response.status, ok: valid };
    };
    report.warmupErrors = 0;
    for (let n = 0; n < 9; n++) {
      try {
        const row = await execute();
        if (!row.ok) report.warmupErrors++;
      } catch {
        cancellation.signal.throwIfAborted();
        report.warmupErrors++;
      }
    }
    for (const [stageIndex, rate] of [2, 5, 10].entries()) {
      mark('benchmark-' + rate + '-rps');
      let canaryStatus;
      try {
        canaryStatus = (
          await request(
            apiUrl + '/auth/forgot-password',
            'POST',
            { email: fixtures.actors[stageIndex].email },
            200 + stageIndex
          )
        ).status;
      } catch (error) {
        cancellation.signal.throwIfAborted();
        canaryStatus = error.cause?.code || error.name;
      }
      const samples = [];
      let sampling = false;
      const sample = async () => {
        if (sampling) return;
        sampling = true;
        try {
          samples.push({
            api: await telemetry(apiTelemetry),
            worker: await telemetry(workerTelemetry),
            queue: await queueSample(),
          });
        } catch {
          /* missing samples fail evidence completeness below */
        } finally {
          sampling = false;
        }
      };
      await sample();
      const timer = setInterval(() => void sample(), 1000);
      let measured;
      try {
        measured = await workload({
          seconds,
          rate,
          concurrency: 12,
          execute,
          signal: cancellation.signal,
        });
      } finally {
        clearInterval(timer);
      }
      await waitFor('last resource sample', () => !sampling, 5000);
      await sample();
      const usage = role => {
        const first = samples[0]?.[role],
          last = samples[samples.length - 1]?.[role];
        if (!first || !last) return null;
        const elapsed = last.uptimeSeconds - first.uptimeSeconds;
        return {
          samples: samples.length,
          meanCpuPercentOfOneCore:
            elapsed > 0
              ? Number(
                  (
                    (last.cpu.user + last.cpu.system - first.cpu.user - first.cpu.system) /
                    (elapsed * 10000)
                  ).toFixed(2)
                )
              : null,
          peakRssBytes: Math.max(...samples.map(sample => sample[role].memory.rss)),
          eventLoopActiveFraction:
            (last.eventLoop.active - first.eventLoop.active) /
            Math.max(
              1,
              last.eventLoop.active +
                last.eventLoop.idle -
                first.eventLoop.active -
                first.eventLoop.idle
            ),
        };
      };
      const stage = {
        ...measured,
        canaryStatus,
        resources: { api: usage('api'), worker: usage('worker') },
        queue: {
          peakWaitingMs: Math.max(0, ...samples.map(sample => sample.queue.oldestWaitingMs)),
          peakFailed: Math.max(0, ...samples.map(sample => sample.queue.counts.failed)),
          stubAccepted: samples.at(-1)?.worker.mailAccepted - samples[0]?.worker.mailAccepted,
          last: samples[samples.length - 1]?.queue,
        },
        correctness: await correctness(db),
      };
      stage.passedLocalScreen =
        qualifies(stage) &&
        canaryStatus === 200 &&
        stage.correctness.passed &&
        stage.resources.api?.meanCpuPercentOfOneCore < 80 &&
        stage.resources.api?.peakRssBytes < 512 * 1024 * 1024 * 0.9 &&
        stage.resources.worker?.peakRssBytes < 256 * 1024 * 1024 * 0.9 &&
        stage.queue.peakWaitingMs < 5000 &&
        stage.queue.peakFailed === 0 &&
        stage.queue.stubAccepted >= 1 &&
        samples.length >= 3;
      report.stages.push(stage);
      save();
    }
    report.candidateLocalRpsWith50PercentHeadroom =
      Math.max(
        0,
        ...report.stages.filter(stage => stage.passedLocalScreen).map(stage => stage.offeredRps)
      ) / 2 || null;
    report.capacityNote =
      'Short local stages identify a candidate only. A representative long soak and staging resource evidence are required before setting supported production capacity.';

    mark('redis-restart-and-worker-kill');
    await stop(worker);
    const acknowledgement = await request(
      apiUrl + '/auth/forgot-password',
      'POST',
      { email: fixtures.actors[12].email },
      212
    );
    if (acknowledgement.status !== 200) throw Error('Recovery enqueue not acknowledged');
    const job = await waitFor('persisted recovery job', async () =>
      (await queue.getWaiting(0, 10)).find(row => row.data.email === fixtures.actors[12].email)
    );
    await docker('stop', '--time', '15', redisName);
    await waitFor(
      'Redis readiness fails closed',
      async () => (await request(apiUrl + '/ready')).status === 503
    );
    await docker('start', redisName);
    await waitFor(
      'Redis reconnects',
      async () => (await request(apiUrl + '/ready')).status === 200
    );
    await waitFor('acknowledged recovery job after Redis reconnect', () => queue.getJob(job.id));
    report.checks.redisRestart = { passed: true, persistedAcknowledgedJob: true };
    await docker('start', worker);
    await waitFor(
      'worker active provider request',
      async () =>
        (await telemetry(workerTelemetry)).mailAttempts > 0 && (await job.getState()) === 'active'
    );
    await docker('kill', '--signal', 'KILL', worker);
    if ((await job.getState()) !== 'active') throw Error('Worker kill missed the active job');
    await docker('start', worker);
    const stalledAt = Date.now();
    await waitFor(
      'stalled job recovery after worker kill',
      async () => (await job.getState()) === 'completed',
      240000
    );
    report.checks.workerKillRestart = {
      passed: true,
      recoveryMilliseconds: Date.now() - stalledAt,
      delivery: 'stub acceptance; at-least-once semantics',
    };
    await request(
      apiUrl + '/auth/forgot-password',
      'POST',
      { email: fixtures.actors[13].email },
      213
    );
    const gracefulJob = await waitFor('second recovery job', async () =>
      (await queue.getJobs(['waiting', 'active'], 0, 10)).find(
        row => row.data.email === fixtures.actors[13].email
      )
    );
    const priorAttempts = (await telemetry(workerTelemetry)).mailAttempts;
    await waitFor(
      'active recovery before SIGTERM',
      async () =>
        (await gracefulJob.getState()) === 'active' &&
        (await telemetry(workerTelemetry)).mailAttempts >= priorAttempts
    );
    report.checks.workerSigterm = await stop(worker);
    if ((await gracefulJob.getState()) !== 'completed')
      throw Error('Worker did not drain its active job on SIGTERM');

    mark('api-shutdown-and-deletion-resume');
    const accepted = await request(
      apiUrl + '/quote/' + fixtures.removed,
      'DELETE',
      undefined,
      0,
      tokens[0]
    );
    if (accepted.status !== 200) throw Error('Deletion not accepted');
    await waitFor('deletion checkpoint', async () =>
      db.collection('deletionjobs').findOne({
        targetId: new ObjectId(fixtures.removed),
        attempts: { $gte: 1 },
        completedAt: { $exists: false },
      })
    );
    report.checks.apiSigterm = await stop(api);
    await docker('start', api);
    await waitFor('API restarted', async () => (await request(apiUrl + '/ready')).status === 200);
    const hidden = await request(
      apiUrl + '/quote/' + fixtures.nested,
      'GET',
      undefined,
      1,
      tokens[1]
    );
    if (hidden.status !== 404) throw Error('Dependent echo became visible after restart');
    await waitFor(
      'deletion cleanup resumed',
      async () =>
        (await db
          .collection('deletionjobs')
          .countDocuments({ completedAt: { $exists: false } })) === 0,
      180000
    );
    report.checks.deletionRestart = {
      passed: true,
      pendingJobs: 0,
      hiddenEchoStatus: hidden.status,
      correctness: await correctness(db),
    };
    if (!report.checks.deletionRestart.correctness.passed)
      throw Error('Deletion restart left inconsistent counters');

    mark('mongodb-outage-reconnect');
    await docker('stop', '--time', '20', mongoName);
    await waitFor(
      'MongoDB readiness fails closed',
      async () => (await request(apiUrl + '/ready')).status === 503,
      30000
    );
    await docker('start', mongoName);
    await waitFor(
      'MongoDB readiness recovers',
      async () => (await request(apiUrl + '/ready')).status === 200,
      60000
    );
    if (
      (await request(apiUrl + '/feed/following?limit=2', 'GET', undefined, 3, tokens[3])).status !==
      200
    )
      throw Error('Authenticated reads did not recover');
    report.checks.mongoReconnect = { passed: true };

    mark('quiesced-backup-and-isolated-restore');
    await stop(api);
    const before = {
      mongo: await mongoFingerprint(db),
      redis: await redisFingerprint(redis),
      correctness: await correctness(db),
    };
    await docker(
      'exec',
      mongoName,
      'mongodump',
      '--db=qotes_bench_' + run,
      '--archive=/tmp/phase5.archive',
      '--gzip'
    );
    await docker('cp', mongoName + ':/tmp/phase5.archive', path.join(out, 'mongo.archive.gz'));
    await docker('exec', redisName, 'redis-cli', '--rdb', '/tmp/phase5.rdb');
    await docker('cp', redisName + ':/tmp/phase5.rdb', path.join(out, 'redis.rdb'));
    const restoredMongo = prefix + 'restored-mongo',
      restoredRedis = prefix + 'restored-redis';
    const restoredInfo = await startContainer(
      restoredMongo,
      'mongo:8.0',
      [
        '--cpus',
        '1',
        '--memory',
        '768m',
        '-p',
        '127.0.0.1::27017',
        '--mount',
        'type=bind,source=' + out + ',target=/backup,readonly',
      ],
      ['mongod', '--replSet', 'phase5', '--bind_ip_all']
    );
    await waitFor('restored Mongo starts', async () =>
      (
        await docker(
          'exec',
          restoredMongo,
          'mongosh',
          '--quiet',
          '--eval',
          'db.adminCommand({ping:1}).ok'
        )
      ).includes('1')
    );
    await docker(
      'exec',
      restoredMongo,
      'mongosh',
      '--quiet',
      '--eval',
      'rs.initiate({_id:"phase5",members:[{_id:0,host:"' + restoredMongo + ':27017"}]})'
    );
    const restoredClient = new MongoClient(
      'mongodb://127.0.0.1:' +
        port(restoredInfo, 27017) +
        '/qotes_bench_' +
        run +
        '?replicaSet=phase5&directConnection=true',
      { serverSelectionTimeoutMS: 3000 }
    );
    clients.push(restoredClient);
    await waitFor('restored primary', async () => {
      await restoredClient.connect();
      return (await restoredClient.db().admin().command({ hello: 1 })).isWritablePrimary;
    });
    await command(
      'docker',
      [
        'exec',
        restoredMongo,
        'mongorestore',
        '--archive=/backup/mongo.archive.gz',
        '--gzip',
        '--stopOnError',
      ],
      { timeout: 900000 }
    );
    await docker(
      'create',
      '--name',
      restoredRedis,
      '--label',
      'qotes.phase5.run=' + run,
      '--network',
      network,
      '--memory',
      '128m',
      '-p',
      '127.0.0.1:' + (await availableLoopbackPort()) + ':6379',
      'redis:7.4',
      'redis-server',
      '--appendonly',
      'no'
    );
    names.push(restoredRedis);
    await docker('cp', path.join(out, 'redis.rdb'), restoredRedis + ':/data/dump.rdb');
    await docker('start', restoredRedis);
    const restoredRedisInfo = await inspect(restoredRedis);
    const restoredCache = new Redis(port(restoredRedisInfo, 6379), '127.0.0.1', {
      maxRetriesPerRequest: 1,
    });
    restoredCache.on('error', () => {});
    clients.push(restoredCache);
    await waitFor('restored Redis', async () => (await restoredCache.ping()) === 'PONG');
    const after = {
      mongo: await mongoFingerprint(restoredClient.db()),
      redis: await redisFingerprint(restoredCache),
      correctness: await correctness(restoredClient.db()),
    };
    if (
      digest(before.mongo) !== digest(after.mongo) ||
      !redisRestoreMatches(before.redis, after.redis) ||
      !after.correctness.passed
    )
      throw Error('Backup restored different data/counters');
    const restoredApi = await startApp(
      prefix + 'restored-api',
      'api',
      restoredMongo,
      restoredRedis,
      imageInfo.Id
    );
    const restoredUrl = 'http://127.0.0.1:' + port(restoredApi, 3000);
    await waitFor(
      'restored API',
      async () => (await request(restoredUrl + '/ready')).status === 200,
      600000
    );
    if (
      (await request(restoredUrl + '/feed/following?limit=2', 'GET', undefined, 4, tokens[4]))
        .status !== 200
    )
      throw Error('Restored session/data unusable');
    report.checks.backupRestore = {
      passed: true,
      method: 'quiesced mongodump/mongorestore and Redis RDB into fresh containers',
      mongo: after.mongo,
      redis: after.redis,
      correctness: after.correctness,
      restoredSessionAccepted: true,
    };

    mark('real-dependency-regressions');
    const testEnv = {
      ...process.env,
      TEST_MONGO_URI: mongoUri,
      TEST_REDIS_URL: 'redis://127.0.0.1:' + port(redisInfo, 6379),
      MONGO_URI: mongoUri,
      REDIS_URL: 'redis://127.0.0.1:' + port(redisInfo, 6379),
      JWT_SECRET: jwtSecret,
      REFRESH_SECRET: jwtSecret,
      BREVO_API_KEY: 'synthetic-not-a-real-api-key',
    };
    const jestOutput = path.join(out, 'jest.json');
    await command(
      process.execPath,
      [
        path.join(root, 'node_modules', 'jest', 'bin', 'jest.js'),
        '--runInBand',
        '--json',
        '--outputFile=' + jestOutput,
      ],
      { env: testEnv }
    );
    const tests = JSON.parse(fs.readFileSync(jestOutput, 'utf8'));
    report.checks.regressions = {
      passed: tests.success,
      passedTests: tests.numPassedTests,
      skippedTests: tests.numPendingTests,
      passedSuites: tests.numPassedTestSuites,
    };
    report.benchmarkPassed =
      report.stages.length === 3 && report.stages.every(stage => stage.passedLocalScreen);
    report.localChecksPassed =
      report.benchmarkPassed && Object.values(report.checks).every(check => check.passed === true);
    report.remainingReleaseGates = [
      'Reviewed dependency audit and remediation of outstanding advisories',
      'Representative staging resources and long soak',
      'Actual frontend HTTPS/cookie flow when deployed',
      'Real provider mail delivery and provider/hosting backup policies',
      'Production alerting, operator restore runbook and capacity sign-off',
    ];
    mark('local-evidence-complete');
    if (!report.localChecksPassed) process.exitCode = 1;
  } catch (error) {
    report.failure = error.message;
    report.failureCause = error.cause?.code;
    report.failureStack = error.stack;
    report.shutdownFailure = error.shutdown;
    if (error.diagnostic) fs.writeFileSync(path.join(out, 'diagnostic.log'), error.diagnostic);
    save();
    throw error;
  } finally {
    cleaningUp = true;
    if (queue) await queue.close().catch(() => {});
    for (const client of clients) {
      if (client instanceof Redis) client.disconnect();
      else await client.close().catch(() => {});
    }
    const cleanupErrors = [];
    for (const name of names.reverse()) {
      try {
        const info = await inspect(name);
        if (!ownedResource(name, info.Config.Labels, run)) throw Error('Resource owner mismatch');
        if (name.includes('api') || name.includes('worker')) {
          try {
            fs.writeFileSync(
              path.join(out, name + '.log'),
              await docker('logs', '--tail', '200', name)
            );
          } catch {
            /* Diagnostics must never prevent cleanup of an owned container. */
          }
        }
        await docker('rm', '-f', '-v', name);
      } catch (error) {
        if (!/No such (object|container)/i.test(error.diagnostic ?? '')) cleanupErrors.push(name);
      }
    }
    try {
      const info = JSON.parse(await docker('network', 'inspect', network))[0];
      if (!ownedResource(network, info.Labels, run)) throw Error('Network owner mismatch');
      await docker('network', 'rm', network);
    } catch (error) {
      if (!/not found|No such network/i.test(error.diagnostic ?? '')) cleanupErrors.push(network);
    }
    report.cleanup = { passed: cleanupErrors.length === 0, retainedResources: cleanupErrors };
    report.finishedAt = new Date().toISOString();
    report.source.sha256AtFinish = sourceFingerprint();
    report.source.changedDuringRun = report.source.sha256 !== report.source.sha256AtFinish;
    process.removeListener('SIGINT', cancel);
    process.removeListener('SIGTERM', cancel);
    save();
    console.log(
      JSON.stringify({
        report: path.relative(root, path.join(out, 'report.json')),
        localChecksPassed: report.localChecksPassed ?? false,
        cleanup: report.cleanup,
        productionCapacity: null,
      })
    );
  }
}
module.exports = { main };
if (require.main === module)
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
