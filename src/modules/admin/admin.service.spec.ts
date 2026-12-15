import { describe, expect, it, jest } from '@jest/globals';
import { Types } from 'mongoose';
import { AdminService } from './admin.service';
import { decodeCursor } from '../../shared/utils/cursor.util';

jest.mock('../../infrastructure/cache/cache-invalidation.service', () => ({ CacheInvalidationService: class {} }));
jest.mock('../notifications/notification.socket', () => ({ getIO: () => null }));
jest.mock('../../shared/utils/redis.utils', () => ({ redis: {}, RedisKeys: {}, CacheTTL: {} }));
const owner = String(new Types.ObjectId()), target = String(new Types.ObjectId()), id = String(new Types.ObjectId());
function query<T>(value: T) {
  const q = { select: (_fields?: string) => q, session: (_session?: unknown) => q, sort: (_sort?: object) => q,
    limit: (_limit?: number) => q, lean: async () => value,
    then: (resolve: (row: T) => unknown, reject?: (error: unknown) => unknown) => Promise.resolve(value).then(resolve, reject),
  };
  return q;
}
function setup() {
  const session = {};
  const row = { _id: id, targetId: target, targetType: 'QUOTE', status: 'PENDING' };
  const quote = { _id: target, creator: owner, isRequote: false, parentQuoteId: undefined as string | undefined };
  const users = { updateOne: jest.fn(async (..._args: unknown[]) => ({ matchedCount: 1 })), exists: jest.fn((..._args: unknown[]) => query({ _id: target })) };
  const quotes = { findById: jest.fn((..._args: unknown[]) => query(quote)), findOne: jest.fn((..._args: unknown[]) => query(null)), updateOne: jest.fn(async (..._args: unknown[]) => ({})) };
  const cases = { db: { transaction: async (fn: (s: object) => unknown) => fn(session) },
    findById: jest.fn((..._args: unknown[]) => query(row)), find: jest.fn((..._args: unknown[]) => query([row])), updateOne: jest.fn(async (..._args: unknown[]) => ({})),
  };
  const reports = { find: jest.fn((..._args: unknown[]) => query([])) };
  const actions = { create: jest.fn(async (...args: unknown[]) => args[0] as object[]), find: jest.fn((..._args: unknown[]) => query([])) };
  const comments = { removeForModeration: jest.fn(async (..._args: unknown[]) => target) };
  const cache = { emitQuoteUpdated: jest.fn(), emitUserUpdated: jest.fn() };
  const service = new AdminService(users as never, quotes as never, reports as never, cases as never, actions as never, comments as never, cache as never);
  return { service, users, quotes, cases, actions, comments, cache, session, row, quote };
}

describe('owner moderation decisions', () => {
  it('hides only the moderator flag and commits the case and reasoned audit in the same session', async () => {
    const { service, quotes, cases, actions, session, cache } = setup();
    await service.decide(id, owner, { action: 'HIDE_QUOTE', reason: 'Reviewed harassment' });
    expect(quotes.updateOne).toHaveBeenCalledWith({ _id: target }, { $set: { isHiddenByModerator: true } }, { session });
    expect(cases.updateOne).toHaveBeenCalledWith({ _id: id }, { $set: { status: 'RESOLVED' } }, { session });
    expect(actions.create).toHaveBeenCalledWith([expect.objectContaining({ actor: owner, targetId: target, action: 'HIDE_QUOTE', reason: 'Reviewed harassment' })], { session });
    expect(cache.emitQuoteUpdated).toHaveBeenCalledWith(target);
  });

  it('allows explicit restoration of a legacy-hidden original with an available creator', async () => {
    const { service, quotes, session } = setup();
    await service.decide(id, owner, { action: 'RESTORE_QUOTE', reason: 'False report reviewed' });
    expect(quotes.updateOne).toHaveBeenCalledWith({ _id: target }, { $set: { isHiddenByModerator: false, isHiddenBySystem: false } }, { session });
  });

  it('cannot restore a deleted/unavailable echo ancestry or a suspended creator', async () => {
    const s = setup(); s.quote.isRequote = true; s.quote.parentQuoteId = String(new Types.ObjectId());
    await expect(s.service.decide(id, owner, { action: 'RESTORE_QUOTE', reason: 'review' })).rejects.toThrow('unavailable creator or ancestry');
    expect(s.quotes.updateOne).not.toHaveBeenCalled();
    expect(s.actions.create).not.toHaveBeenCalled();
    const other = setup(); other.users.exists.mockReturnValueOnce(query(null) as never);
    await expect(other.service.decide(id, owner, { action: 'RESTORE_QUOTE', reason: 'review' })).rejects.toThrow('unavailable creator or ancestry');
  });

  it('removes comments through the shared transactional counter/Activity cleanup', async () => {
    const s = setup(); s.row.targetType = 'COMMENT';
    await s.service.decide(id, owner, { action: 'REMOVE_COMMENT', reason: 'Abuse' });
    expect(s.comments.removeForModeration).toHaveBeenCalledWith(target, s.session);
    expect(s.cache.emitQuoteUpdated).toHaveBeenCalledWith(target);
  });

  it('revokes old sessions on suspension without reviving them on restoration', async () => {
    const s = setup(); s.row.targetType = 'USER';
    await s.service.decide(id, owner, { action: 'SUSPEND_USER', reason: 'Repeated abuse' });
    expect(s.users.updateOne).toHaveBeenCalledWith({ _id: target, isBanned: { $ne: true } }, { $set: { isBanned: true }, $inc: { credentialVersion: 1 } }, { session: s.session });
    await s.service.decide(id, owner, { action: 'RESTORE_USER', reason: 'Appeal reviewed' });
    expect(s.users.updateOne).toHaveBeenCalledWith({ _id: target, isBanned: { $ne: false } }, { $set: { isBanned: false } }, { session: s.session });
  });

  it('protects the owner account and rejects mismatched target actions', async () => {
    const s = setup();
    await expect(s.service.decide(id, owner, { action: 'REMOVE_COMMENT', reason: 'review' })).rejects.toThrow('comment case');
    s.row.targetType = 'USER'; s.row.targetId = owner;
    await expect(s.service.decide(id, owner, { action: 'SUSPEND_USER', reason: 'review' })).rejects.toThrow('own account');
  });

  it('dismisses without changing content and publishes no success if the audit write fails', async () => {
    const s = setup();
    await s.service.decide(id, owner, { action: 'DISMISS', reason: 'No violation' });
    expect(s.quotes.updateOne).not.toHaveBeenCalled();
    s.actions.create.mockRejectedValueOnce(new Error('audit failed'));
    await expect(s.service.decide(id, owner, { action: 'HIDE_QUOTE', reason: 'review' })).rejects.toThrow('audit failed');
    expect(s.cache.emitQuoteUpdated).not.toHaveBeenCalled();
  });

  it('paginates the queue and keeps audit history accessible after target/case deletion', async () => {
    const s = setup(); const next = { ...s.row, _id: String(new Types.ObjectId()) };
    s.cases.find.mockReturnValueOnce(query([s.row, next]));
    const page = await s.service.reportQueue({ limit: 1 });
    expect(page.cases).toHaveLength(1); expect(decodeCursor(page.pagination.cursor)).toEqual({ _id: id });
    await s.service.history(id, { limit: 1 });
    expect(s.cases.findById).not.toHaveBeenCalled();
    await s.service.history(undefined, {});
    expect(s.actions.find).toHaveBeenLastCalledWith({});
  });
});
