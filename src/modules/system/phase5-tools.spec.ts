import { describe, expect, it } from '@jest/globals';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { percentile, summarize, workload, digest, ownedResource, qualifies, fixtureEnvironmentMatches, redisRestoreMatches } = require('../../../scripts/phase5-core.cjs');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { seed } = require('../../../scripts/phase5-fixtures.cjs');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { initializeModelIndexes, gracefulExit, availableLoopbackPort } = require('../../../scripts/phase5-core.cjs');

describe('Phase 5 evidence tools', () => {
  it('allocates and releases a loopback port for a stable Docker mapping', async () => {
    const port = await availableLoopbackPort();
    expect(Number.isInteger(port) && port > 0 && port <= 65535).toBe(true);
    const server = (await import('node:net')).createServer();
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  });
  it('accepts Nest SIGTERM completion but rejects forced kill, OOM and application failure', () => {
    expect(gracefulExit({ ExitCode: 0, OOMKilled: false })).toBe(true);
    expect(gracefulExit({ ExitCode: 143, OOMKilled: false })).toBe(true);
    expect(gracefulExit({ ExitCode: 137, OOMKilled: false })).toBe(false);
    expect(gracefulExit({ ExitCode: 0, OOMKilled: true })).toBe(false);
    expect(gracefulExit({ ExitCode: 1, OOMKilled: false })).toBe(false);
  });
  it('waits for every model index and fails rather than benchmarking an incomplete schema', async () => {
    let release!: () => void;
    let finished = false;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const initialization = initializeModelIndexes([{ models: { Quote: { init: () => pending } } }]).then(() => { finished = true; });
    await Promise.resolve();
    expect(finished).toBe(false);
    release(); await initialization;
    expect(finished).toBe(true);
    await expect(initializeModelIndexes([])).rejects.toThrow('not registered');
    await expect(initializeModelIndexes([{ models: { Quote: { init: async () => { throw Error('index failure'); } } } }])).rejects.toThrow('index failure');
  });
  it('verifies restored data and expiry without treating naturally expired rate-limit keys as data loss', () => {
    const session = { key: 'session', type: 'string', sha256: 'fixture', expiresAt: 100000 };
    const before = { entries: [session, { key: 'throttle', type: 'string', sha256: 'old', expiresAt: 1000 }] };
    const after = { capturedAt: 2000, entries: [{ ...session }] };
    expect(redisRestoreMatches(before, after)).toBe(true);
    expect(redisRestoreMatches(before, { ...after, entries: [] })).toBe(false);
    expect(redisRestoreMatches(before, { ...after, entries: [{ ...session, sha256: 'changed' }] })).toBe(false);
    expect(redisRestoreMatches(before, { ...after, entries: [{ ...session, expiresAt: null }] })).toBe(false);
    expect(redisRestoreMatches(before, { ...after, entries: [{ ...session, expiresAt: 50000 }] })).toBe(false);
    expect(redisRestoreMatches(before, { ...after, entries: [session, { key: 'throttle', type: 'string', sha256: 'changed', expiresAt: null }] })).toBe(false);
  });
  it('restricts the mail/telemetry preload to the generated Docker hosts, not credentials or an external URI with a matching database name', () => {
    const run = '0123456789ab';
    const env = { PHASE5_RUN_ID: run, PHASE5_METRICS_TOKEN: 'a'.repeat(48), MONGO_URI: 'mongodb://qotes-p5-' + run + '-mongo:27017/qotes_bench_' + run + '?replicaSet=phase5&directConnection=true', REDIS_URL: 'redis://qotes-p5-' + run + '-redis:6379' };
    expect(fixtureEnvironmentMatches(env)).toBe(true);
    expect(fixtureEnvironmentMatches({ ...env, MONGO_URI: env.MONGO_URI.replace('qotes-p5-' + run + '-mongo', 'live.example.com') })).toBe(false);
    expect(fixtureEnvironmentMatches({ ...env, REDIS_URL: 'redis://qotes-p5-' + run + '-redis@live.example.com' })).toBe(false);
    expect(fixtureEnvironmentMatches({ ...env, MONGO_URI: env.MONGO_URI + '&proxyHost=live.example.com' })).toBe(false);
  });
  it('calculates percentiles and includes HTTP throttling and transport failures in errors', () => {
    expect(percentile([], .95)).toBeNull();
    expect(percentile([4, 1, 2, 3], .5)).toBe(2);
    expect(summarize([{ ms: 10, operation: 'read', status: 200, ok: true }, { ms: 20, status: 429, ok: false }, { ms: 100, status: 'transport-error', ok: false }])).toMatchObject({ completed: 3, errors: 2, p50Ms: 20, p95Ms: 100, statuses: { 200: 1, 429: 1, 'transport-error': 1 } });
  });
  it('measures the full scheduled duration and records dropped arrivals instead of hiding saturation', async () => {
    let active = 0, peak = 0;
    const result = await workload({ seconds: 1, rate: 20, concurrency: 1, execute: async () => {
      peak = Math.max(peak, ++active);
      await new Promise(resolve => setTimeout(resolve, 150)); active--;
      return { operation: 'read', status: 200, ok: true };
    } });
    expect(peak).toBe(1); expect(result.offered).toBe(20);
    expect(result.dropped).toBeGreaterThan(0);
    expect(result.completed + result.dropped).toBe(20);
    expect(result.elapsedSeconds).toBeGreaterThanOrEqual(.99);
    expect(result.achievedRps).toBeLessThanOrEqual(result.completed / .99);
  });
  it('only permits cleanup of matching run-owned names and never seeds a foreign or existing database', async () => {
    const run = '0123456789ab';
    expect(ownedResource('qotes-p5-' + run + '-api', { 'qotes.phase5.run': run }, run)).toBe(true);
    expect(ownedResource('live-api', { 'qotes.phase5.run': run }, run)).toBe(false);
    expect(ownedResource('qotes-p5-' + run + '-api', {}, run)).toBe(false);
    expect(ownedResource('qotes-p5--api', { 'qotes.phase5.run': '' }, '')).toBe(false);
    await expect(seed({ databaseName: 'production' }, run, 'unused')).rejects.toThrow('must match');
    await expect(seed({ databaseName: 'qotes_bench_' + run, listCollections: () => ({ toArray: async () => [{}] }) }, run, 'unused')).rejects.toThrow('must be empty');
  });
  it('keeps fingerprints stable across object key order and rejects incomplete or failed capacity evidence', async () => {
    expect(digest({ b: 2, a: 1 })).toBe(digest({ a: 1, b: 2 }));
    const valid = { completed: 10, errorRate: 0, dropped: 0, p95Ms: 100, p99Ms: 200 };
    expect(qualifies(valid)).toBe(true);
    for (const bad of [{ p95Ms: null }, { p99Ms: 2000 }, { dropped: 1 }, { errorRate: .1 }, { completed: 0 }]) expect(qualifies({ ...valid, ...bad })).toBe(false);
    await expect(workload({ seconds: 1, rate: 10, concurrency: 1.5 })).rejects.toThrow('Invalid bounded workload');
    const controller = new AbortController(); controller.abort(new Error('operator stopped'));
    await expect(workload({ seconds: 1, rate: 1, execute: () => { throw Error('should not send'); }, signal: controller.signal })).rejects.toThrow('operator stopped');
  });
});
