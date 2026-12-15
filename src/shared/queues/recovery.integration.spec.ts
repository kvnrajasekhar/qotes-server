import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { randomUUID } from 'crypto';
import { Queue, Worker } from 'bullmq';
import Redis from 'ioredis';

const suite = process.env.TEST_REDIS_URL ? describe : describe.skip;
suite('persisted recovery job restart', () => {
  const name = 'test-recovery-' + randomUUID();
  let redis: Redis, queue: Queue, worker: Worker;
  beforeAll(() => {
    redis = new Redis(process.env.TEST_REDIS_URL, { maxRetriesPerRequest: null });
    queue = new Queue(name, { connection: redis });
  });
  afterAll(async () => {
    if (worker) await worker.close();
    if (queue) { await queue.obliterate({ force: true }); await queue.close(); }
    redis?.disconnect();
  });
  it('delivers persisted work after the producer closes and a fresh consumer starts', async () => {
    const job = await queue.add('password-recovery', { type: 'password-recovery', email: 'fixture@example.com' });
    await queue.close();
    queue = new Queue(name, { connection: redis });
    expect(await queue.getJob(job.id)).toBeDefined();
    const delivered = new Promise<string>((resolve, reject) => {
      worker = new Worker(name, async next => { resolve(next.data.email); }, { connection: redis });
      worker.on('error', reject);
    });
    await expect(delivered).resolves.toBe('fixture@example.com');
  });
});
