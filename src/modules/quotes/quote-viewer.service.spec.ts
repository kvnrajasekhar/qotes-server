import { describe, expect, it, jest } from '@jest/globals';
import { Types } from 'mongoose';
import { QuoteViewerService } from './quote-viewer.service';

describe('QuoteViewerService', () => {
  it('loads viewer state by quote ID and strips historical image and reaction fields', async () => {
    const id = new Types.ObjectId();
    const other = new Types.ObjectId();
    const echoId = new Types.ObjectId();
    const viewerId = new Types.ObjectId().toString();
    const collectionId = new Types.ObjectId();
    const select = (rows: unknown[]) => ({ select: () => ({ lean: async () => rows }) });
    const reactions = { find: jest.fn((..._args: unknown[]) => select([{ quote: id, type: 'clap' }])) };
    const items = { distinct: jest.fn(async (..._args: unknown[]) => [id]) };
    const quotes = { find: jest.fn((..._args: unknown[]) => select([{ _id: echoId, parentQuoteId: id }])) };
    const collections = {
      findOne: jest.fn((..._args: unknown[]) => ({ lean: async () => ({ _id: collectionId }) })),
    };
    const service = new QuoteViewerService(quotes as never, reactions as never, collections as never, items as never);
    const data = [
      { _id: id, imageUrl: 'legacy.png', reactions: { clap: 2, like: 3 } },
      { _id: other },
    ];

    expect(await service.serialize(data, viewerId)).toEqual([
      {
        _id: id,
        reactions: { insightful: 0, empowering: 0, resonant: 0, artistic: 0, clap: 2 },
        userReaction: 'clap',
        isSaved: true,
        echoId: String(echoId),
      },
      {
        _id: other,
        reactions: { insightful: 0, empowering: 0, resonant: 0, artistic: 0, clap: 0 },
        userReaction: null,
        isSaved: false,
        echoId: null,
      },
    ]);
    expect(reactions.find).toHaveBeenCalledWith({ user: viewerId, quote: { $in: [id, other] } });
    expect(collections.findOne).toHaveBeenCalledWith({ owner: viewerId, isDefault: true });
    expect(items.distinct).toHaveBeenCalledWith('quoteId', { collectionId, quoteId: { $in: [id, other] } });
  });
});
