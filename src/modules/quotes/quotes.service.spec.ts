import { describe, it, expect, jest } from '@jest/globals';
import { Types } from 'mongoose';
import { QuotesService } from './quotes.service';
import { buildQuoteCursorQuery, decodeCursor, encodeCursor } from '../../shared/utils/cursor.util';
import { rejectNearDuplicate, screenQuoteText } from './quote-integrity';

jest.mock('../../infrastructure/cache/cache-invalidation.service', () => ({ CacheInvalidationService: class {} }));
jest.mock('../../shared/utils/redis.utils', () => ({ redis: {}, RedisKeys: {}, CacheTTL: {} }));

const creator = new Types.ObjectId().toString();
const id = new Types.ObjectId().toString();

function setup() {
  const session = {};
  const quote = { _id: id, creator: new Types.ObjectId(creator), parentQuoteId: undefined as string | undefined };
  Object.assign(quote, { toObject: () => ({ _id: quote._id, creator: quote.creator, parentQuoteId: quote.parentQuoteId }) });
  const cleanup = { deleteMany: jest.fn(async (..._args: unknown[]) => ({})), distinct: jest.fn((..._args: unknown[]) => ({ session: async () => [] })) };
  const quotes = {
    db: { model: () => cleanup, transaction: jest.fn(async (fn: (session: object) => Promise<unknown>) => fn(session)) },
    create: jest.fn(async (..._args: unknown[]) => [quote]),
    populate: jest.fn(async (row: unknown, _options: unknown) => row),
    findById: jest.fn(async (..._args: unknown[]) => quote),
    findOneAndUpdate: jest.fn(async (..._args: unknown[]) => quote),
    find: jest.fn((..._args: unknown[]) => {
      const query = {
        sort: () => query,
        limit: () => query,
        select: () => query,
        populate: () => query,
        session: () => query,
        lean: async (): Promise<unknown[]> => [],
      };
      return query;
    }),
    updateOne: jest.fn(async (..._args: unknown[]) => ({ matchedCount: 1 })),
    updateMany: jest.fn(async (..._args: unknown[]) => ({})),
    countDocuments: jest.fn(async (..._args: unknown[]) => 0),
    deleteOne: jest.fn(async (..._args: unknown[]) => ({ deletedCount: 1 })),
  };
  const users = { updateOne: jest.fn(async (..._args: unknown[]) => ({ matchedCount: 1 })) };
  const cache = { warmUpQuoteCache: jest.fn() };
  const invalidation = { emitQuoteCreated: jest.fn(), emitQuoteDeleted: jest.fn(), emitQuoteUpdated: jest.fn() };
  const safety = { lockActiveUser: jest.fn(), unavailableUserIds: async () => [] };
  const viewer = { serialize: jest.fn(async (rows: unknown[], _viewerId?: string) => rows) };
  const service = new QuotesService(quotes as never, users as never, {} as never, cache as never, invalidation as never, safety as never, viewer as never);
  return { service, quotes, users, invalidation, session, cleanup, quote, viewer };
}

describe('quote profile counter', () => {
  it('rejects an original with a parent before opening a transaction', async () => {
    const { service, quotes } = setup();
    await expect(service.createQuote({ text: 'A valid original quote', creator, parentQuoteId: id }))
      .rejects.toThrow('Only echoes can have a parent quote');
    expect(quotes.db.transaction).not.toHaveBeenCalled();
  });

  it('increments the creator count in the transaction that inserts the quote', async () => {
    const { service, quotes, users, session } = setup();
    await service.createQuote({ text: 'A quote', creator });
    expect(quotes.create).toHaveBeenCalledWith(expect.any(Array), { session });
    expect(users.updateOne).toHaveBeenCalledWith({ _id: creator }, { $inc: { 'stats.quoteCount': 1 } }, { session });
  });

  it('fails the transaction and emits no success event when the counter update fails', async () => {
    const { service, users, invalidation } = setup();
    users.updateOne.mockRejectedValueOnce(new Error('counter write failed'));
    await expect(service.createQuote({ text: 'A quote', creator })).rejects.toThrow('counter write failed');
    expect(invalidation.emitQuoteCreated).not.toHaveBeenCalled();
  });

  it('decrements only after a successful owner deletion, in the same transaction', async () => {
    const { service, users, quotes, session } = setup();
    await service.deleteQuote(id, creator);
    expect(quotes.deleteOne).toHaveBeenCalledWith({ _id: id, creator }, { session });
    expect(users.updateOne).toHaveBeenCalledWith({ _id: creator, 'stats.quoteCount': { $gt: 0 } }, { $inc: { 'stats.quoteCount': -1 } }, { session });
  });

  it('does not decrement for a concurrent or repeated deletion', async () => {
    const { service, quotes, users } = setup();
    quotes.deleteOne.mockResolvedValueOnce({ deletedCount: 0 });
    await expect(service.deleteQuote(id, creator)).rejects.toThrow('Quote not found');
    expect(users.updateOne).not.toHaveBeenCalled();
  });

  it('rejects another owner without changing their count', async () => {
    const { service, users, quotes } = setup();
    await expect(service.deleteQuote(id, new Types.ObjectId().toString())).rejects.toThrow('Cannot delete');
    expect(quotes.deleteOne).not.toHaveBeenCalled();
    expect(users.updateOne).not.toHaveBeenCalled();
  });
});

describe('quote API integrity and pagination', () => {
  it('returns an ID tie-breaker from the last returned quote and accepts legacy cursors', async () => {
    const { service, quotes } = setup();
    const createdAt = new Date('2026-01-01T00:00:00Z');
    const secondId = new Types.ObjectId().toString();
    quotes.find.mockImplementationOnce(() => {
      const query = { sort: () => query, limit: () => query, select: () => query, populate: () => query,
        session: () => query, lean: async () => [{ _id: id, createdAt }, { _id: secondId, createdAt }] };
      return query;
    });
    quotes.countDocuments.mockResolvedValue(2);
    const result = await service.getAllQuotes(creator, undefined, 1);
    const cursor = result.pagination.cursor!;
    expect(decodeCursor(cursor)).toEqual({ createdAt: createdAt.toISOString(), _id: id });
    await service.getAllQuotes(creator, cursor, 1);
    expect(quotes.find.mock.calls[1][0]).toMatchObject({
      $or: [{ createdAt: { $lt: createdAt.toISOString() } }, { createdAt: createdAt.toISOString(), _id: { $lt: id } }],
    });
    expect(result.pagination).toMatchObject({ total: 2, hasMore: true });
    expect(buildQuoteCursorQuery(encodeCursor({ createdAt }))).toEqual({ createdAt: { $lt: createdAt.toISOString() } });
    await expect(service.getAllQuotes(creator, 'invalid')).rejects.toThrow('Invalid quote cursor');
  });

  it('screens configured whole phrases without rejecting longer words', () => {
    const prior = process.env.QUOTE_BLOCKED_TERMS;
    process.env.QUOTE_BLOCKED_TERMS = 'bad word';
    try {
      expect(() => screenQuoteText('That contains a BAD—WORD.')).toThrow('blocked word or phrase');
      expect(() => screenQuoteText('That contains a bad wordsmith.')).not.toThrow();
    } finally {
      if (prior === undefined) delete process.env.QUOTE_BLOCKED_TERMS;
      else process.env.QUOTE_BLOCKED_TERMS = prior;
    }
  });

  it('rejects similar originals and allows distinct quotes', () => {
    const previous = 'Small, consistent actions can change the course of an ordinary day';
    expect(() => rejectNearDuplicate('Small consistent actions can change the course of an ordinary day.', [previous])).toThrow('too similar');
    expect(() => rejectNearDuplicate('Small consistent actions can change the course of an ordinary week.', [previous])).toThrow('too similar');
    expect(() => rejectNearDuplicate('Patience is a practice that grows slowly.', [previous])).not.toThrow();
  });
});


describe('quote cleanup consistency', () => {
  it('hides nested echoes and clears their Activity links without detaching commentary', async () => {
    const { service, quotes, cleanup, session, invalidation } = setup();
    const child = new Types.ObjectId();
    const nested = new Types.ObjectId();
    const rows = [[{ _id: child }], [{ _id: nested }], []];
    quotes.find.mockImplementation(() => { const query = { select: () => query, session: () => query, lean: async () => rows.shift() ?? [] }; return query as never; });
    await service.deleteQuote(id, creator);
    expect(quotes.updateMany).toHaveBeenCalledWith({ _id: { $in: [child, nested] } }, { $set: { isHiddenBySystem: true } }, { session });
    expect(invalidation.emitQuoteUpdated).toHaveBeenCalledWith(String(child));
    expect(invalidation.emitQuoteUpdated).toHaveBeenCalledWith(String(nested));
    expect(cleanup.deleteMany).toHaveBeenCalledWith(expect.objectContaining({ $or: expect.arrayContaining([{ 'metadata.quoteId': { $in: [id, String(child), String(nested)] } }]) }), { session });
  });
  it('cleans dependent data in the deletion transaction and decrements its parent echo count', async () => {
    const { service, quotes, quote, cleanup, session, invalidation } = setup();
    quote.parentQuoteId = new Types.ObjectId().toString();
    await service.deleteQuote(id, creator);
    expect(cleanup.deleteMany).toHaveBeenCalledWith({ quote: id }, { session });
    expect(cleanup.deleteMany).toHaveBeenCalledWith({ quoteId: id }, { session });
    expect(cleanup.deleteMany).toHaveBeenCalledWith({ type: 'QUOTE', targetId: id }, { session });
    expect(quotes.updateOne).toHaveBeenCalledWith({ _id: quote.parentQuoteId, requotes: { $gt: 0 } }, { $inc: { requotes: -1 } }, { session });
    expect(invalidation.emitQuoteUpdated).toHaveBeenCalledWith(quote.parentQuoteId);
  });
  it('does not report success if dependent cleanup fails', async () => {
    const { service, cleanup, invalidation, users } = setup();
    cleanup.deleteMany.mockRejectedValueOnce(new Error('cleanup failed'));
    await expect(service.deleteQuote(id, creator)).rejects.toThrow('cleanup failed');
    expect(invalidation.emitQuoteDeleted).not.toHaveBeenCalled();
    expect(users.updateOne).not.toHaveBeenCalled();
  });
});


describe('quote mutation response wiring', () => {
  it('populates only public creator fields and serializes create and update responses with viewer state', async () => {
    const { service, quotes, quote, viewer } = setup();
    await service.createQuote({ creator, text: 'A valid original quote' });
    expect(quotes.populate).toHaveBeenCalledWith(expect.any(Object), { path: 'creator', select: 'username firstName lastName avatarUrl' });
    expect(viewer.serialize).toHaveBeenCalledWith(expect.any(Array), creator);
    quotes.findById.mockReturnValue({ session: async () => quote } as never);
    await service.updateQuote(id, creator, { author: 'Updated attribution' });
    expect(viewer.serialize).toHaveBeenCalledTimes(2);
    await service.getQuotesByUser({ userId: creator });
    expect(viewer.serialize).toHaveBeenCalledTimes(3);
  });
});
