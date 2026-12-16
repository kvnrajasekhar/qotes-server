import { describe, expect, it, jest } from '@jest/globals';
import { Types } from 'mongoose';
import { CollectionsService } from './collections.service';

jest.mock('../../infrastructure/cache/cache-invalidation.service', () => ({ CacheInvalidationService: class {} }));

describe('Bookmarks', () => {
  function setup() {
    const owner = String(new Types.ObjectId());
    const collectionId = new Types.ObjectId();
    const quoteId = String(new Types.ObjectId());
    const session = {};
    const collections = {
      findOne: jest.fn((..._args: unknown[]) => ({ lean: async () => ({ _id: collectionId, isPrivate: true, name: 'Bookmarks' }) })),
    };
    const items = {
      db: { transaction: async (callback: (value: typeof session) => unknown) => callback(session) },
      create: jest.fn<(...args: unknown[]) => Promise<unknown>>().mockResolvedValue([{ addedAt: new Date() }]),
      deleteOne: jest.fn<() => Promise<unknown>>().mockResolvedValue({ deletedCount: 1 }),
    };
    const quotes = {
      findOne: () => ({ select: () => ({ session: () => ({ lean: async () => ({ creator: owner }) }) }) }),
      updateOne: jest.fn<(...args: unknown[]) => Promise<unknown>>(),
    };
    const safety = { assertQuoteAvailable: jest.fn(), unavailableUserIds: async () => [], assertCanInteract: jest.fn(), lockActiveUser: jest.fn() };
    const cache = { emitCollectionUpdated: jest.fn(), emitQuoteUpdated: jest.fn() };
    const service = new CollectionsService(collections as never, items as never, quotes as never, {} as never, safety as never, cache as never);
    return { service, owner, collectionId, quoteId, session, collections, items, quotes };
  }

  it('resolves the default alias for the owner and increments the count only after saving', async () => {
    const { service, owner, collectionId, quoteId, session, collections, items, quotes } = setup();

    await expect(service.addItem(owner, 'default', quoteId)).resolves.toEqual({
      collectionId, quoteId, addedAt: expect.any(Date),
    });
    expect(collections.findOne).toHaveBeenCalledWith({ owner, isDefault: true });
    expect(items.create).toHaveBeenCalledWith([{ collectionId, quoteId }], { session });
    expect(quotes.updateOne).toHaveBeenCalledWith({ _id: quoteId }, { $inc: { saves: 1 } }, { session });
  });

  it('rejects a duplicate save and an absent delete without changing quote counters', async () => {
    const { service, owner, collectionId, quoteId, collections, items, quotes } = setup();
    items.create.mockRejectedValue({ code: 11000 });
    items.deleteOne.mockResolvedValue({ deletedCount: 0 });

    await expect(service.addItem(owner, String(collectionId), quoteId)).rejects.toMatchObject({ status: 409 });
    await expect(service.removeItem(owner, String(collectionId), quoteId)).rejects.toMatchObject({ status: 404 });
    expect(collections.findOne).toHaveBeenCalledWith({ _id: String(collectionId), owner });
    expect(quotes.updateOne).not.toHaveBeenCalled();
  });
});
