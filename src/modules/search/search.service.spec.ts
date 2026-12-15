import { describe, expect, it, jest } from '@jest/globals';
import { Types } from 'mongoose';
import { SearchService, literalSearch, searchCursor } from './search.service';
import { decodeCursor, encodeCursor } from '../../shared/utils/cursor.util';

jest.mock('../safety/safety.service', () => ({ SafetyService: class {} }));

function setup(rows: object[] = []) {
  const aggregate = jest.fn((..._args: unknown[]) => ({ option: async () => rows }));
  const users = { collection: { name: 'users' }, aggregate };
  const quotes = { aggregate, populate: async (items: object[]) => items };
  const blockedId = new Types.ObjectId();
  const safety = { blockedUserIds: jest.fn(async () => [blockedId]) };
  const viewer = { serialize: jest.fn(async (items: object[], _viewerId?: string) => items) };
  const service = new SearchService(users as never, quotes as never, safety as never, viewer as never);
  return { service, aggregate, safety, viewer, blockedId };
}

describe('search contract', () => {
  it('treats regex characters literally', () => {
    const value = '.*[a](b)$^+?{x}|\\';
    expect(new RegExp('^' + literalSearch(value) + '$').test(value)).toBe(true);
    expect(new RegExp(literalSearch('.*')).test('anything')).toBe(false);
  });

  it('uses an allowlist of public user fields and filters blocked and banned users', async () => {
    const { service, aggregate, blockedId } = setup();
    await service.search({ q: 'reader', type: 'users' }, new Types.ObjectId().toString());
    const pipeline = aggregate.mock.calls[0][0] as unknown as object[];
    expect(pipeline[0]).toMatchObject({ $match: { _id: { $nin: [blockedId] }, isBanned: { $ne: true } } });
    expect(pipeline[pipeline.length - 1]).toEqual({ $project: { username: 1, firstName: 1, lastName: 1, avatarUrl: 1, bio: 1, stats: 1, score: 1 } });
  });

  it('roundtrips score and ID cursors with an ID tie-breaker and rejects cross-query reuse', async () => {
    const id = new Types.ObjectId();
    const { service } = setup([{ _id: id, score: 100 }, { _id: new Types.ObjectId(), score: 0 }]);
    const page = await service.search({ q: 'reader', type: 'users', limit: 1 });
    const decoded = decodeCursor(page.pagination.cursor!);
    expect(decoded._id).toBe(String(id));
    expect(searchCursor(page.pagination.cursor!, String(decoded.scope), 'users')).toEqual({ $or: [
      { score: { $lt: 100 } }, { score: 100, _id: { $gt: id } }
    ] });
    await expect(service.search({ q: 'other', type: 'users', cursor: page.pagination.cursor! })).rejects.toThrow('Invalid search cursor');
  });

  it('rejects malformed cursors and missing hashtag terms', async () => {
    const { service } = setup();
    expect(() => searchCursor('broken', 'scope', 'quotes')).toThrow('Invalid search cursor');
    expect(() => searchCursor(encodeCursor({ scope: 'scope', score: 1, _id: 'invalid' }), 'scope', 'users')).toThrow();
    await expect(service.search({ q: '#', type: 'hashtags' })).rejects.toThrow('Enter a hashtag');
  });

  it('filters hidden quotes, joins author visibility, and serializes viewer state', async () => {
    const { service, aggregate, viewer } = setup([{ _id: new Types.ObjectId(), score: 0, text: 'Words' }]);
    const page = await service.search({ q: 'Words', type: 'quotes' }, 'viewer');
    expect(aggregate.mock.calls[0][0][0]).toMatchObject({ $match: { isHiddenByModerator: { $ne: true } } });
    expect((aggregate.mock.calls[0][0] as object[])[0]).toMatchObject({ $match: { isHiddenBySystem: { $ne: true } } });
    expect(JSON.stringify(aggregate.mock.calls[0][0])).toContain('account.isBanned');
    expect(viewer.serialize).toHaveBeenCalledWith(expect.any(Array), 'viewer');
    expect(page.items[0]).not.toHaveProperty('score');
  });

  it('normalizes hashtag variants and counts each matching quote once', async () => {
    const { service, aggregate } = setup([{ _id: 'wisdom', score: 3 }]);
    const page = await service.search({ q: '#wis', type: 'hashtags' });
    expect(page.items).toEqual([{ tag: 'wisdom', usageCount: 3 }]);
    expect(aggregate.mock.calls[0][0]).toContainEqual({ $group: { _id: { tag: '$tag', quote: '$_id' } } });
  });

  it('supports exact hashtag browsing from a quote search', async () => {
    const { service, aggregate } = setup();
    await service.search({ q: '#Wisdom', type: 'quotes' });
    const first = (aggregate.mock.calls[0][0] as { $match: { hashtags: RegExp } }[])[0];
    expect(first.$match.hashtags.test('wisdom')).toBe(true);
    expect(first.$match.hashtags.test('#WISDOM')).toBe(true);
    expect(first.$match.hashtags.test('wisdoms')).toBe(false);
  });
});
