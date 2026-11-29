import { describe, it, expect, jest } from '@jest/globals';
import { Types } from 'mongoose';
import { QuotesService } from './quotes.service';

jest.mock('../../infrastructure/cache/cache-invalidation.service', () => ({ CacheInvalidationService: class {} }));
jest.mock('../../shared/utils/redis.utils', () => ({ redis: {}, RedisKeys: {}, CacheTTL: {} }));

const creator = new Types.ObjectId().toString();
const id = new Types.ObjectId().toString();

function setup() {
  const session = {};
  const quote = { _id: id, creator: new Types.ObjectId(creator) };
  const quotes = {
    db: { transaction: jest.fn(async (fn: (session: object) => Promise<unknown>) => fn(session)) },
    create: jest.fn(async (..._args: unknown[]) => [quote]),
    findById: jest.fn(async (..._args: unknown[]) => quote),
    find: jest.fn(() => ({ select: () => ({ session: () => ({ lean: async () => [] }) }) })),
    deleteOne: jest.fn(async (..._args: unknown[]) => ({ deletedCount: 1 })),
  };
  const users = { updateOne: jest.fn(async (..._args: unknown[]) => ({ matchedCount: 1 })) };
  const cache = { warmUpQuoteCache: jest.fn() };
  const invalidation = { emitQuoteCreated: jest.fn(), emitQuoteDeleted: jest.fn() };
  const safety = { lockActiveUser: jest.fn() };
  const service = new QuotesService(quotes as never, users as never, {} as never, cache as never, invalidation as never, safety as never, {} as never);
  return { service, quotes, users, invalidation, session };
}

describe('quote profile counter', () => {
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
