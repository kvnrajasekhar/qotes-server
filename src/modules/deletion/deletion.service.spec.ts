import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { Types } from 'mongoose';
import { DeletionService, DELETION_BATCH } from './deletion.service';
import { deletionVisible } from '../quotes/deletion-visibility';
import { deletionVisibleNotices } from '../notifications/deletion-visibility';

jest.mock('../../infrastructure/cache/cache-invalidation.service', () => ({ CacheInvalidationService: class {} }));
jest.mock('../notifications/notification.socket', () => ({ getIO: () => undefined }));
type Row = { _id: string; [field: string]: unknown };
const id = () => String(new Types.ObjectId());
afterEach(() => jest.useRealTimers());
const get = (row: unknown, field: string): unknown => field.split('.').reduce((value, key) => (value as Record<string, unknown>)?.[key], row);
function set(row: Row, field: string, value: unknown) {
  const keys = field.split('.'); let object: Record<string, unknown> = row;
  for (const key of keys.slice(0, -1)) object = (object[key] ??= {}) as Record<string, unknown>;
  if (value === undefined) delete object[keys[keys.length - 1]]; else object[keys[keys.length - 1]] = value;
}
function equal(left: unknown, right: unknown): boolean {
  if (Array.isArray(left)) return left.some(value => equal(value, right));
  return String(left) === String(right);
}
function match(row: Row, filter: Record<string, unknown>): boolean {
  return Object.entries(filter).every(([key, expected]) => {
    if (key === '$or') return (expected as Record<string, unknown>[]).some(part => match(row, part));
    const actual = get(row, key);
    if (expected && typeof expected === 'object' && !(expected instanceof Date) && !(expected instanceof Types.ObjectId)) {
      return Object.entries(expected).every(([op, value]) => {
        if (op === '$exists') return (actual !== undefined) === value;
        if (op === '$ne') return !equal(actual, value);
        if (op === '$in') return (value as unknown[]).some(other => equal(actual, other));
        if (op === '$gt') return String(actual) > String(value);
        // The fixture advances immediately to the next scheduled batch.
        if (op === '$lte') return true;
        throw Error('Unsupported fixture operator: ' + op);
      });
    }
    return equal(actual, expected);
  });
}
function fixture(seed: Record<string, Row[]> = {}) {
  let state: Record<string, Row[]> = structuredClone(seed);
  let failModel: string | undefined;
  const limits: number[] = [];
  const calls: { name: string; method: string; filter: Record<string, unknown>; session?: unknown }[] = [];
  const update = (row: Row, changes: Record<string, Record<string, unknown>>, insert = false) => {
    for (const [op, fields] of Object.entries(changes)) for (const [field, value] of Object.entries(fields)) {
      if (op === '$set' || (op === '$setOnInsert' && insert)) set(row, field, value);
      else if (op === '$inc') set(row, field, Number(get(row, field) ?? 0) + Number(value));
      else if (op === '$unset') set(row, field, undefined);
      else if (op === '$currentDate') set(row, field, new Date());
      else if (op === '$pull') set(row, field, (get(row, field) as unknown[]).filter(item => !equal(item, value)));
    }
  };
  const query = (value: unknown) => {
    const q = {
      select: () => q, session: () => q, populate: () => q,
      sort: () => { if (Array.isArray(value)) value.sort((a: Row, b: Row) => a._id.localeCompare(b._id)); return q; },
      limit: (n: number) => { limits.push(n); if (Array.isArray(value)) value = value.slice(0, n); return q; },
      lean: async () => structuredClone(value),
      then: (resolve: (value: unknown) => unknown, reject?: (error: unknown) => unknown) => Promise.resolve(structuredClone(value)).then(resolve, reject),
    }; return q;
  };
  const db = {
    transaction: async (callback: (session: object) => unknown) => {
      const before = structuredClone(state);
      try { return await callback({ transaction: true }); }
      catch (error) { state = before; throw error; }
    },
    model: (name: string) => {
      const rows = () => state[name] ??= [];
      const find = (filter: Record<string, unknown>) => rows().filter(row => match(row, filter));
      const modify = (filter: Record<string, unknown>, changes: Record<string, Record<string, unknown>>, options: { upsert?: boolean; session?: unknown } = {}) => {
        calls.push({ name, method: 'update', filter, session: options.session });
        let row = find(filter)[0];
        if (!row && options.upsert) { row = { _id: id(), ...filter, attempts: 0 }; rows().push(row); update(row, changes, true); }
        else if (row) update(row, changes);
        return row;
      };
      return {
        find: (filter: Record<string, unknown>) => query(find(filter)),
        findOne: (filter: Record<string, unknown>) => query(find(filter).sort((a, b) => Number(a.dueAt ?? 0) - Number(b.dueAt ?? 0))[0] ?? null),
        findById: (_id: string) => query(find({ _id })[0] ?? null),
        exists: (filter: Record<string, unknown>) => query(find(filter)[0] ?? null),
        findOneAndUpdate: (filter: Record<string, unknown>, changes: Record<string, Record<string, unknown>>, options?: object) => query(modify(filter, changes, options) ?? null),
        updateOne: async (filter: Record<string, unknown>, changes: Record<string, Record<string, unknown>>, options?: object) => ({ matchedCount: Number(Boolean(modify(filter, changes, options))) }),
        updateMany: async (filter: Record<string, unknown>, changes: Record<string, Record<string, unknown>>, options?: { session?: unknown }) => {
          const found = find(filter); found.forEach(row => update(row, changes));
          calls.push({ name, method: 'updateMany', filter, session: options?.session });
          return { matchedCount: found.length };
        },
        deleteOne: async (filter: Record<string, unknown>, options?: { session?: unknown }) => {
          const found = find(filter)[0]; state[name] = rows().filter(row => row !== found);
          calls.push({ name, method: 'deleteOne', filter, session: options?.session }); return { deletedCount: Number(Boolean(found)) };
        },
        deleteMany: async (filter: Record<string, unknown>, options?: { session?: unknown }) => {
          const found = find(filter); state[name] = rows().filter(row => !found.includes(row));
          calls.push({ name, method: 'deleteMany', filter, session: options?.session });
          if (failModel === name) { failModel = undefined; throw Error('Injected batch failure'); }
          return { deletedCount: found.length };
        },
      };
    },
  };
  const media = { getPublicIdFromUrl: jest.fn(() => 'avatar'), deleteImage: jest.fn(async () => {}) };
  const cache = { emitUserDeleted: jest.fn(), emitQuoteDeleted: jest.fn(), emitUserUpdated: jest.fn(), emitQuoteUpdated: jest.fn() };
  const service = () => new DeletionService(db as never, media as never, cache as never);
  const step = async (worker = service()) => {
    return worker.processNext();
  };
  return { db, service, step, limits, calls, media, cache, rows: (model: string) => state[model] ?? [], fail: (model: string) => { failModel = model; },
    finish: async () => { const worker = service(); for (let n = 0; n < 2000; n++) if (!(await step(worker))) return; throw Error('Cleanup did not finish'); },
  };
}

describe('durable bounded deletion', () => {
  it('retains the checkpoint when avatar cleanup stalls and retries the same idempotent removal', async () => {
    jest.useFakeTimers();
    const owner = id();
    const f = fixture({ User: [{ _id: owner, avatarUrl: 'https://avatar' }] });
    await f.service().requestAccount(owner);
    for (let n = 0; n < 100 && Number(f.rows('DeletionJob')[0].phase) < 15; n++) await f.step();
    f.media.deleteImage.mockImplementationOnce(() => new Promise(() => {}));
    const rejected = expect(f.step()).rejects.toThrow('Avatar cleanup timed out');
    await jest.advanceTimersByTimeAsync(10000); await rejected;
    expect(f.rows('DeletionJob')[0]).toMatchObject({ phase: 15, failedAttempts: 1 });
    await f.finish();
    expect(f.media.deleteImage).toHaveBeenCalledTimes(2);
  });
  it('accepts a quote deletion once, denies other authors, and resumes dependent cleanup after a batch rollback and restart', async () => {
    const owner = id(), peer = id(), root = id(), child = id(), nested = id(), parent = id(), comment = id(), echoComment = id();
    const f = fixture({ User: [{ _id: owner, stats: { quoteCount: 2 } }, { _id: peer }],
      Quote: [{ _id: root, creator: owner, parentQuoteId: parent, isRequote: true }, { _id: parent, requotes: 1 }, { _id: child, isRequote: true, parentQuoteId: root }, { _id: nested, isRequote: true, parentQuoteId: child }],
      Comment: [{ _id: comment, quote: root }, { _id: echoComment, quote: child, text: 'Hidden commentary thread' }],
      Reaction: Array.from({ length: 120 }, () => ({ _id: id(), quote: root })),
      Notification: [{ _id: id(), referenceId: comment, referenceType: 'Comment' }, { _id: id(), referenceId: child, referenceType: 'Quote' }, { _id: id(), referenceId: echoComment, referenceType: 'Comment' }],
    });
    await expect(f.service().requestQuote(root, peer)).rejects.toThrow('Cannot delete another');
    await f.service().requestQuote(root, owner); await f.service().requestQuote(root, owner);
    expect(get(f.rows('User')[0], 'stats.quoteCount')).toBe(1);
    expect(f.rows('Quote').find(row => row._id === parent)?.requotes).toBe(0);
    expect(f.rows('DeletionJob')).toHaveLength(1);
    expect(await deletionVisible(f.db as never, f.rows('Quote').filter(row => row._id === nested))).toEqual([]);
    // Let descendants and comments checkpoint, then fail a reaction batch after its delete.
    f.fail('Reaction'); let failed = false;
    for (let n = 0; n < 60; n++) { try { if (!(await f.step())) break; } catch { failed = true; break; } }
    expect(failed).toBe(true); expect(f.rows('Reaction')).toHaveLength(120);
    await f.finish();
    expect(f.rows('Quote').some(row => row._id === root)).toBe(false);
    expect(f.rows('Quote').find(row => row._id === child)).toMatchObject({ parentQuoteId: root, isHiddenBySystem: true });
    expect(f.rows('Reaction')).toEqual([]); expect(f.rows('Comment')).toEqual([expect.objectContaining({ _id: echoComment, text: 'Hidden commentary thread' })]); expect(f.rows('Notification')).toEqual([]);
    expect(f.rows('DeletionJob').every(row => row.completedAt)).toBe(true);
    expect(Math.max(...f.limits)).toBe(DELETION_BATCH);
    expect(f.calls.filter(call => call.method.startsWith('delete')).every(call => call.session)).toBe(true);
  });

  it('blocks an account immediately, cleans shared counters once across restarts, preserves tombstones/replies and moderation state', async () => {
    const owner = id(), peer = id(), root = id(), other = id(), comment = id(), reply = id(), collection = id();
    const f = fixture({ User: [{ _id: owner, avatarUrl: 'https://avatar', credentialVersion: 3 }, { _id: peer, stats: { followerCount: 1, followingCount: 1 } }],
      Quote: [{ _id: root, creator: owner }, { _id: other, creator: peer, reactions: { clap: 1 }, saves: 1, commentsCount: 1 }],
      Follow: [{ _id: id(), follower: owner, following: peer }, { _id: id(), follower: peer, following: owner }],
      Collection: [{ _id: collection, owner }], CollectionItem: [{ _id: id(), collectionId: collection, quoteId: other }],
      Reaction: [{ _id: id(), user: owner, quote: other, type: 'clap' }], ReactionToggle: [{ _id: id(), user: owner }],
      Comment: [{ _id: comment, author: owner, quote: other, text: 'Remove me', requestResponse: { text: 'secret' }, repliesCount: 1 }, { _id: reply, author: peer, quote: other, parentComment: comment }],
      Report: [{ _id: id(), reporterId: owner, targetId: other }], ReportStats: [{ _id: id(), targetId: other, totalReports: 1, status: 'RESOLVED' }],
    });
    await f.service().requestAccount(owner);
    expect(f.rows('User')[0]).toMatchObject({ isBanned: true, credentialVersion: 4, deletionRequestedAt: expect.any(Date) });
    expect(await deletionVisible(f.db as never, [f.rows('Quote')[0]])).toEqual([]);
    f.media.deleteImage.mockRejectedValueOnce(Error('provider offline'));
    f.fail('Reaction'); let rolledBack = false;
    for (let n = 0; n < 200 && Number(f.rows('DeletionJob')[0].phase) < 15; n++) {
      try { await f.step(); } catch (error) {
        expect((error as Error).message).toBe('Injected batch failure'); rolledBack = true;
        expect(get(f.rows('Quote').find(row => row._id === other), 'reactions.clap')).toBe(1);
        expect(f.rows('Reaction')).toHaveLength(1);
      }
    }
    expect(rolledBack).toBe(true);
    await expect(f.step()).rejects.toThrow('provider offline');
    expect(f.rows('DeletionJob')[0].phase).toBe(15);
    await f.step(); await f.step(); await f.finish();
    expect(f.rows('User').map(row => row._id)).toEqual([peer]);
    expect(f.rows('User')[0].stats).toEqual({ followerCount: 0, followingCount: 0 });
    expect(f.rows('Quote').find(row => row._id === other)).toMatchObject({ reactions: { clap: 0 }, saves: 0, commentsCount: 0 });
    expect(f.rows('Comment').find(row => row._id === comment)).toMatchObject({ author: null, text: '', isDeleted: true });
    expect(f.rows('Comment').find(row => row._id === comment)).not.toHaveProperty('requestResponse');
    expect(f.rows('Comment').find(row => row._id === reply)?.parentComment).toBe(comment);
    expect(f.rows('ReportStats')[0]).toMatchObject({ totalReports: 0, status: 'RESOLVED' });
    expect(f.rows('ReactionToggle')).toEqual([]);
    const before = structuredClone(f.rows('Quote')); await f.finish(); expect(f.rows('Quote')).toEqual(before);
  });

  it('hides deleted or missing ancestry in nested echoes and Activity before cleanup, and locks mutation ancestry in the transaction', async () => {
    const owner = id(), root = id(), child = id(), nested = id(), comment = id();
    const f = fixture({ User: [{ _id: owner }], Quote: [{ _id: root, creator: owner }, { _id: child, isRequote: true, parentQuoteId: root }, { _id: nested, isRequote: true, parentQuoteId: child }], Comment: [{ _id: comment, quote: nested }] });
    const echo = f.rows('Quote')[2];
    expect(await deletionVisible(f.db as never, [echo], {} as never, true)).toHaveLength(1);
    expect(f.calls.filter(call => call.method === 'updateMany').map(call => call.name)).toEqual(['Quote', 'User']);
    await f.service().requestQuote(root, owner);
    const notices = [{ referenceType: 'Quote', referenceId: nested }, { referenceType: 'Comment', referenceId: comment }, { referenceType: 'User', referenceId: owner }];
    expect(await deletionVisibleNotices(f.db as never, notices)).toEqual([notices[2]]);
    expect(await deletionVisible(f.db as never, [{ _id: id(), isRequote: true, parentQuoteId: id() }])).toEqual([]);
  });
  it('terminates cyclic legacy descendant cleanup without reviving or repeatedly decrementing records', async () => {
    const owner = id(), root = id(), child = id();
    const f = fixture({ User: [{ _id: owner, stats: { quoteCount: 1 } }], Quote: [{ _id: root, creator: owner, isRequote: true, parentQuoteId: child }, { _id: child, isRequote: true, parentQuoteId: root }] });
    expect(await deletionVisible(f.db as never, f.rows('Quote'))).toEqual([]);
    await f.service().requestQuote(root, owner); await f.finish();
    expect(f.rows('DeletionJob')).toHaveLength(3);
    expect(f.rows('DeletionJob').every(row => row.completedAt)).toBe(true);
    expect(get(f.rows('User')[0], 'stats.quoteCount')).toBe(0);
  });
});
