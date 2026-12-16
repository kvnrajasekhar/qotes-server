jest.mock('./deletion-visibility', () => ({ deletionVisible: async (_db: unknown, rows: unknown[]) => rows }));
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


describe('echo response contract', () => {
  const viewerId = String(new Types.ObjectId());
  function setup(ancestors: Record<string, unknown>[], excluded: Types.ObjectId[] = []) {
    const query = (rows: unknown[]) => { const q = { select: () => q, populate: jest.fn((..._args: unknown[]) => q), session: () => q, lean: async () => rows }; return q; };
    const parentQueries: ReturnType<typeof query>[] = [];
    const quotes = {
      db: { model: (name: string) => ({ find: () => query(name === 'User' ? excluded.map(_id => ({ _id })) : []) }) },
      find: jest.fn((filter: Record<string, unknown>) => {
        if (!filter._id) return query([]);
        const ids = (filter._id as { $in: string[] }).$in;
        const rows = ancestors.filter(row => ids.includes(String(row._id)) && !row.isHiddenBySystem && !excluded.some(id => String(id) === String(row.creator)));
        const q = query(rows); parentQueries.push(q); return q;
      }),
    };
    const reactions = { find: jest.fn((..._args: unknown[]) => query(ancestors.map(row => ({ quote: row._id, type: 'clap' })))) };
    const collections = { findOne: () => ({ lean: async () => ({ _id: new Types.ObjectId() }) }) };
    const items = { distinct: async () => ancestors.map(row => row._id) };
    return { service: new QuoteViewerService(quotes as never, reactions as never, collections as never, items as never), quotes, reactions, parentQueries };
  }
  it('returns the original quote and its own viewer state for plain and commentary echoes', async () => {
    const original = { _id: new Types.ObjectId(), text: 'Original తెలుగు\nSecond line', author: 'A speaker', creator: new Types.ObjectId(), imageUrl: 'historical.png', reactions: { clap: 3, obsolete: 9 } };
    const echo = { _id: new Types.ObjectId(), isRequote: true, parentQuoteId: original._id, text: '' };
    const { service, quotes, reactions, parentQueries } = setup([original]);
    const result = await service.serialize([echo, { ...echo, _id: new Types.ObjectId(), text: 'My commentary' }], viewerId);
    expect(result[0]).toMatchObject({ text: '', parentUnavailable: false, parent: { _id: original._id, text: original.text, author: original.author, isSaved: true, userReaction: 'clap', reactions: { clap: 3 } } });
    expect(result[1]).toMatchObject({ text: 'My commentary', parent: { text: original.text } });
    expect(result[0]).not.toHaveProperty('imageUrl');
    expect(result[0].parent).not.toHaveProperty('imageUrl');
    expect(result[0].parent!.reactions).not.toHaveProperty('obsolete');
    expect(quotes.find).toHaveBeenCalledWith(expect.objectContaining({ _id: { $in: [String(original._id)] }, isHiddenBySystem: { $ne: true } }));
    expect(parentQueries[0].populate).toHaveBeenCalledWith('creator', 'username firstName lastName avatarUrl');
    expect(reactions.find).toHaveBeenCalledWith(expect.objectContaining({ quote: { $in: expect.arrayContaining([original._id]) } }));
  });
  it('flattens echo ancestry to the original without nesting response objects', async () => {
    const original = { _id: new Types.ObjectId(), text: 'An original quote', isRequote: false };
    const middle = { _id: new Types.ObjectId(), text: '', isRequote: true, parentQuoteId: original._id };
    const echo = { _id: new Types.ObjectId(), text: '', isRequote: true, parentQuoteId: middle._id };
    const { service } = setup([original, middle]);
    const [result] = await service.serialize([echo]);
    expect(result).toMatchObject({ parentQuoteId: middle._id, parent: { _id: original._id, text: original.text }, parentUnavailable: false });
    expect(result.parent).not.toHaveProperty('parent');
    expect(result.isSaved).toBe(false);
    expect(result.parent!.isSaved).toBe(false);
  });
  it('does not expose missing, hidden, banned, or blocked originals', async () => {
    const forbiddenCreator = new Types.ObjectId();
    for (const originals of [[], [{ _id: new Types.ObjectId(), text: 'Hidden', isHiddenBySystem: true }], [{ _id: new Types.ObjectId(), text: 'Banned', creator: forbiddenCreator }]]) {
      const parentId = originals[0]?._id ?? new Types.ObjectId();
      const { service, quotes } = setup(originals, [forbiddenCreator]);
      const [result] = await service.serialize([{ _id: new Types.ObjectId(), text: 'Visible commentary', isRequote: true, parentQuoteId: parentId }], viewerId);
      expect(result).toMatchObject({ parent: null, parentUnavailable: true, text: 'Visible commentary' });
      expect(JSON.stringify(result)).not.toContain('Banned');
      expect(quotes.find).toHaveBeenCalledWith(expect.objectContaining({ creator: { $nin: [forbiddenCreator] } }));
    }
  });
  it('bounds cyclic and excessively deep ancestry', async () => {
    const first = new Types.ObjectId(), second = new Types.ObjectId();
    const cycle = setup([{ _id: first, isRequote: true, parentQuoteId: second }, { _id: second, isRequote: true, parentQuoteId: first }]);
    const [cyclic] = await cycle.service.serialize([{ _id: new Types.ObjectId(), isRequote: true, parentQuoteId: first }]);
    expect(cyclic.parentUnavailable).toBe(true);
    expect(cycle.quotes.find).toHaveBeenCalledTimes(2);
    const ids = Array.from({ length: 22 }, () => new Types.ObjectId());
    const deep = setup(ids.map((_id, index) => ({ _id, isRequote: index < ids.length - 1, parentQuoteId: ids[index + 1], text: 'Deep quote' })));
    const [limited] = await deep.service.serialize([{ _id: new Types.ObjectId(), isRequote: true, parentQuoteId: ids[0] }]);
    expect(limited.parentUnavailable).toBe(true);
    expect(deep.quotes.find).toHaveBeenCalledTimes(20);
  });
});
