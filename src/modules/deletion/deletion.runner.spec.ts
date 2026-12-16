import { afterEach, expect, it, jest } from '@jest/globals';
import { DeletionRunner } from './deletion.runner';
jest.mock('./deletion.service', () => ({ DeletionService: class {} }));
afterEach(() => jest.useRealTimers());
it('runs one batch at a time, backs off while idle, and stops scheduling on shutdown', async () => {
  jest.useFakeTimers();
  const processNext = jest.fn(async () => false).mockResolvedValueOnce(true);
  const runner = new DeletionRunner({ processNext } as never);
  runner.onApplicationBootstrap();
  await jest.advanceTimersByTimeAsync(5000);
  expect(processNext).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(100);
  expect(processNext).toHaveBeenCalledTimes(2);
  await runner.onModuleDestroy();
  await jest.advanceTimersByTimeAsync(10000);
  expect(processNext).toHaveBeenCalledTimes(2);
});
