const { performance } = require('node:perf_hooks');
const { createHash } = require('node:crypto');
const { createServer } = require('node:net');

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
function percentile(values, fraction) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return Number(sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)].toFixed(2));
}
function summarize(rows) {
  const latency = rows.map(row => row.ms);
  return {
    completed: rows.length,
    errors: rows.filter(row => !row.ok).length,
    statuses: rows.reduce((counts, row) => {
      counts[row.status] = (counts[row.status] || 0) + 1;
      return counts;
    }, {}),
    p50Ms: percentile(latency, 0.5),
    p95Ms: percentile(latency, 0.95),
    p99Ms: percentile(latency, 0.99),
  };
}
async function workload({ seconds, rate, concurrency = 12, execute, signal }) {
  if (
    !Number.isInteger(seconds) ||
    seconds < 1 ||
    seconds > 60 ||
    !Number.isFinite(rate) ||
    rate < 1 ||
    rate > 50 ||
    !Number.isInteger(concurrency) ||
    concurrency < 1 ||
    concurrency > 50
  )
    throw Error('Invalid bounded workload');
  const start = performance.now(),
    stop = start + seconds * 1000;
  const pending = new Set(),
    rows = [];
  let offered = 0,
    dropped = 0;
  while (performance.now() < stop) {
    signal?.throwIfAborted();
    const due = start + (offered * 1000) / rate;
    if (due >= stop) break;
    await pause(Math.max(0, due - performance.now()));
    signal?.throwIfAborted();
    if (performance.now() >= stop) break;
    const index = offered++;
    if (pending.size >= concurrency) {
      dropped++;
      continue;
    }
    const task = (async () => {
      const began = performance.now();
      try {
        const result = await execute(index);
        rows.push({ ...result, ms: performance.now() - began });
      } catch {
        rows.push({
          operation: 'transport',
          status: 'transport-error',
          ok: false,
          ms: performance.now() - began,
        });
      }
    })();
    pending.add(task);
    task.finally(() => pending.delete(task));
  }
  const scheduled = Math.ceil(seconds * rate);
  const schedulerMissed = Math.max(0, scheduled - offered);
  await pause(Math.max(0, stop - performance.now()));
  await Promise.all(pending);
  const elapsedSeconds = (performance.now() - start) / 1000;
  const summary = summarize(rows);
  return {
    offeredRps: rate,
    scheduledSeconds: seconds,
    elapsedSeconds: Number(elapsedSeconds.toFixed(3)),
    offered: scheduled,
    dropped: dropped + schedulerMissed,
    schedulerMissed,
    achievedRps: Number((summary.completed / elapsedSeconds).toFixed(2)),
    successfulRps: Number((rows.filter(row => row.ok).length / elapsedSeconds).toFixed(2)),
    errorRate: summary.completed ? summary.errors / summary.completed : 1,
    ...summary,
    operations: Object.fromEntries(
      [...new Set(rows.map(row => row.operation))].map(op => [
        op,
        summarize(rows.filter(row => row.operation === op)),
      ])
    ),
  };
}
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map(key => [key, canonical(value[key])])
    );
  return value;
}
function digest(value) {
  return createHash('sha256')
    .update(JSON.stringify(canonical(JSON.parse(JSON.stringify(value)))))
    .digest('hex');
}
function ownedResource(name, labels, run) {
  return (
    /^[a-f0-9]{12}$/.test(run) &&
    name.startsWith('qotes-p5-' + run + '-') &&
    labels?.['qotes.phase5.run'] === run
  );
}
function qualifies(stage) {
  return (
    stage.completed > 0 &&
    Number.isFinite(stage.p95Ms) &&
    Number.isFinite(stage.p99Ms) &&
    stage.errorRate <= 0.01 &&
    stage.dropped === 0 &&
    stage.p95Ms <= 750 &&
    stage.p99Ms <= 1500
  );
}
function fixtureEnvironmentMatches(env) {
  try {
    const run = env.PHASE5_RUN_ID,
      mongo = new URL(env.MONGO_URI),
      redis = new URL(env.REDIS_URL);
    const prefix = 'qotes-p5-' + run + '-';
    return (
      /^[a-f0-9]{12}$/.test(run || '') &&
      /^[a-f0-9]{48}$/.test(env.PHASE5_METRICS_TOKEN || '') &&
      mongo.protocol === 'mongodb:' &&
      !mongo.username &&
      !mongo.password &&
      !mongo.hash &&
      [prefix + 'mongo', prefix + 'restored-mongo'].includes(mongo.hostname) &&
      mongo.pathname === '/qotes_bench_' + run &&
      [...mongo.searchParams.keys()].every(key =>
        ['replicaSet', 'directConnection'].includes(key)
      ) &&
      redis.protocol === 'redis:' &&
      !redis.username &&
      !redis.password &&
      !redis.search &&
      !redis.hash &&
      [prefix + 'redis', prefix + 'restored-redis'].includes(redis.hostname)
    );
  } catch {
    return false;
  }
}
function redisRestoreMatches(before, after) {
  const restored = new Map(after.entries.map(row => [row.key, row]));
  const originalKeys = new Set(before.entries.map(row => row.key));
  for (const row of before.entries) {
    const other = restored.get(row.key);
    if (!other && row.expiresAt !== null && row.expiresAt <= after.capturedAt) continue;
    if (!other || row.type !== other.type || row.sha256 !== other.sha256) return false;
    if ((row.expiresAt === null) !== (other.expiresAt === null)) return false;
    if (row.expiresAt !== null && Math.abs(row.expiresAt - other.expiresAt) > 2000) return false;
  }
  return after.entries.every(row => originalKeys.has(row.key));
}
async function initializeModelIndexes(connections) {
  const models = connections.flatMap(connection => Object.values(connection.models));
  if (!models.length) throw Error('Application models are not registered');
  await Promise.all(models.map(model => model.init()));
  return models.length;
}
function gracefulExit(state) {
  // Nest re-sends SIGTERM after its shutdown hooks, producing exit code 143.
  return !state.OOMKilled && [0, 143].includes(state.ExitCode);
}
async function availableLoopbackPort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  await new Promise((resolve, reject) =>
    server.close(error => (error ? reject(error) : resolve()))
  );
  return port;
}
module.exports = {
  availableLoopbackPort,
  gracefulExit,
  initializeModelIndexes,
  redisRestoreMatches,
  pause,
  percentile,
  summarize,
  workload,
  digest,
  ownedResource,
  qualifies,
  fixtureEnvironmentMatches,
};
