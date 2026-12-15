import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { Queue } from 'bullmq';

jest.mock('bullmq', () => ({ Queue: jest.fn() }));
jest.mock('../utils/redis.utils', () => ({ redis: {} }));
const enabled = process.env.NOTIFICATIONS_ENABLED;
afterEach(() => {
  jest.useRealTimers(); jest.resetModules();
  if (enabled === undefined) delete process.env.NOTIFICATIONS_ENABLED; else process.env.NOTIFICATIONS_ENABLED = enabled;
});

describe('durable recovery producer', () => {
  it('persists recovery with Activity disabled and waits for enqueue success', async () => {
    process.env.NOTIFICATIONS_ENABLED = 'false';
    let commit: (job: { id: string }) => void;
    const add = jest.fn((_name: string, _data: unknown, _options: unknown) => new Promise<{ id: string }>(resolve => { commit = resolve; }));
    jest.mocked(Queue).mockImplementation(() => ({ add, on: jest.fn() }) as never);
    const { enqueueNotificationJob } = await import('./quoteNotifications.queue');
    let acknowledged = false;
    const request = enqueueNotificationJob({ type: 'password-recovery', email: 'fixture@example.com' }).then(job => { acknowledged = true; return job; });
    await Promise.resolve(); expect(acknowledged).toBe(false);
    commit({ id: 'stored' });
    await expect(request).resolves.toEqual({ id: 'stored' });
    expect(add).toHaveBeenCalledWith('password-recovery', { type: 'password-recovery', email: 'fixture@example.com' }, expect.any(Object));
    await expect(enqueueNotificationJob({ type: 'user-follow' })).resolves.toBeNull();
    expect(add).toHaveBeenCalledTimes(1);
    const options = jest.mocked(Queue).mock.calls.slice(-1)[0][1];
    expect(options.defaultJobOptions).toMatchObject({ attempts: 3, backoff: { type: 'exponential', delay: 1000 } });
  });

  it('bounds a pending enqueue and rejects queue failures without false acknowledgment', async () => {
    jest.useFakeTimers(); process.env.NOTIFICATIONS_ENABLED = 'false';
    const actualQueue = (await import('bullmq')).Queue;
    const add = jest.fn<() => Promise<unknown>>(() => new Promise(() => {}));
    jest.mocked(actualQueue).mockImplementation(() => ({ add, on: jest.fn() }) as never);
    const { enqueueNotificationJob } = await import('./quoteNotifications.queue');
    const pending = expect(enqueueNotificationJob({ type: 'password-recovery', email: 'fixture@example.com' })).rejects.toThrow('Recovery queue unavailable');
    await jest.advanceTimersByTimeAsync(5000); await pending;
    add.mockRejectedValueOnce(new Error('unavailable'));
    await expect(enqueueNotificationJob({ type: 'password-recovery', email: 'fixture@example.com' })).rejects.toThrow('unavailable');
    expect(jest.getTimerCount()).toBe(0);
  });
});
