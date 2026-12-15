import { describe, expect, it, jest } from '@jest/globals';
import { Worker } from 'bullmq';
import logger from '../shared/utils/logger.util';
import { sendPasswordRecovery } from '../infrastructure/mailer/password-recovery';

jest.mock('bullmq', () => ({ Worker: jest.fn(() => ({ on: jest.fn(), close: jest.fn() })) }));
jest.mock('../shared/utils/redis.utils', () => ({ redis: { duplicate: jest.fn(() => ({})) } }));
jest.mock('../config/database', () => ({ connectToDatabase: jest.fn(async () => {}) }));
jest.mock('../infrastructure/mailer/password-recovery', () => ({ sendPasswordRecovery: jest.fn(async () => {}) }));
jest.mock('../infrastructure/mailer/email.service', () => ({ sendEmail: jest.fn() }));
jest.mock('../shared/utils/logger.util', () => ({ __esModule: true, default: { info: jest.fn(), error: jest.fn(), warn: jest.fn() } }));

describe('notification worker recovery wiring', () => {
  it('uses the recovery handler, propagates failure for retries, and logs no job payload or reset link', async () => {
    const signals = ['SIGTERM', 'SIGINT'] as const;
    const before = signals.map(signal => new Set(process.listeners(signal)));
    try {
      await import('./notification.worker');
      const processor = jest.mocked(Worker).mock.calls[0][1] as (job: unknown) => Promise<unknown>;
      const data = { type: 'password-recovery', email: 'fixture@example.com', link: 'secret-reset-link' };
      await expect(processor({ id: 'fixture', name: 'password-recovery', data })).resolves.toEqual({ processed: true });
      expect(sendPasswordRecovery).toHaveBeenCalledWith(data.email);
      expect(JSON.stringify(jest.mocked(logger.info).mock.calls)).not.toContain(data.email);
      expect(JSON.stringify(jest.mocked(logger.info).mock.calls)).not.toContain(data.link);
      jest.mocked(sendPasswordRecovery).mockRejectedValueOnce(new Error('provider unavailable'));
      await expect(processor({ id: 'fixture', name: 'password-recovery', data })).rejects.toThrow('provider unavailable');
    } finally {
      signals.forEach((signal, i) => process.listeners(signal).forEach(listener => {
        if (!before[i].has(listener)) process.removeListener(signal, listener);
      }));
    }
  });
});
