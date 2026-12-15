import { describe, expect, it, jest } from '@jest/globals';
import { Types } from 'mongoose';
import { SafetyService } from './safety.service';

jest.mock('../../infrastructure/cache/cache-invalidation.service', () => ({ CacheInvalidationService: class {} }));
const reporter = String(new Types.ObjectId()), target = new Types.ObjectId();
function setup() {
  const session = {};
  const exists = jest.fn((_filter: object) => ({ session: async (_s: object) => ({ _id: target }) }));
  const report = { db: { model: () => ({ exists }), transaction: async (fn: (s: object) => unknown) => fn(session) }, create: jest.fn(async (..._args: unknown[]) => [{ _id: target }]) };
  const user = { updateOne: jest.fn(async (..._args: unknown[]) => ({ matchedCount: 1 })), exists };
  const quote = { exists, updateOne: jest.fn(async (..._args: unknown[]) => ({})) };
  const stats = { findOneAndUpdate: jest.fn(async (..._args: unknown[]) => ({ status: 'PENDING', totalReports: 10 })) };
  const service = new SafetyService({} as never, report as never, user as never, quote as never, {} as never, stats as never, {} as never);
  return { service, report, quote, stats, exists, session };
}
describe('manual report review', () => {
  it('keeps the tenth report pending without automatically hiding the quote', async () => {
    const s = setup();
    expect(await s.service.report(reporter, { targetType: 'quote', targetId: String(target), reason: 'Review this' })).toMatchObject({ status: 'PENDING' });
    expect(s.quote.updateOne).not.toHaveBeenCalled();
    expect(s.report.create).toHaveBeenCalledWith([expect.objectContaining({ targetType: 'QUOTE', reason: 'Review this' })], { session: s.session });
  });
  it('accepts comment reports and rejects deleted or missing targets', async () => {
    const s = setup();
    await s.service.report(reporter, { targetType: 'comment', targetId: String(target), reason: 'Abusive comment' });
    expect(s.exists).toHaveBeenCalledWith({ _id: String(target), isDeleted: { $ne: true } });
    expect(s.report.create).toHaveBeenCalledWith([expect.objectContaining({ targetType: 'COMMENT' })], { session: s.session });
    s.exists.mockReturnValueOnce({ session: async () => null } as never);
    await expect(s.service.report(reporter, { targetType: 'comment', targetId: String(target), reason: 'Review' })).rejects.toThrow('target not found');
  });
});
