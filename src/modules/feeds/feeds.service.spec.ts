import { describe, expect, it, jest } from '@jest/globals';
import { Types } from 'mongoose';
import { FeedsService } from './feeds.service';

jest.mock('../../shared/utils/redis.utils', () => ({ redis: {}, RedisKeys: {}, CacheTTL: {} }));

describe('personalized feeds', () => {
  it('applies existing profile preferences and item exclusions to every personalized feed', async () => {
    const userId = String(new Types.ObjectId());
    const hiddenCreator = String(new Types.ObjectId());
    const hiddenQuote = String(new Types.ObjectId());
    const follow = new Types.ObjectId();
    const blocked = new Types.ObjectId();
    const query = {
      sort: () => query,
      limit: () => query,
      populate: () => query,
      lean: async () => [],
    };
    const quotes = { find: jest.fn((..._args: unknown[]) => query) };
    const follows = { find: () => ({ select: () => ({ lean: async () => [{ following: follow }] }) }) };
    const safety = { unavailableUserIds: async () => [blocked] };
    const viewer = { serialize: async (rows: unknown[]) => rows };
    const profile = { categories: ['Business'], hashtags: ['#news'], authors: [hiddenCreator, 'Jane Doe'] };
    const users = { findById: () => ({ select: () => ({ lean: async () => ({ preferences: profile }) }) }) };
    const signals = { find: () => ({ lean: async () => [
      { type: 'QUOTE', targetId: hiddenQuote }, { type: 'TAG', targetId: 'politics' },
      { type: 'AUTHOR', targetId: 'invalid-old-id' },
    ] }) };
    const feeds = new FeedsService(quotes as never, follows as never, safety as never, viewer as never,
      users as never, signals as never);

    await feeds.getGlobalFeed({ userId, category: 'Wisdom' });
    await feeds.getFollowingFeed({ userId });
    await feeds.getDiscoverFeed({ userId });
    for (const [filter] of quotes.find.mock.calls) {
      expect(filter).toMatchObject({
        isHiddenBySystem: { $ne: true }, isHiddenByModerator: { $ne: true },
        _id: { $nin: [hiddenQuote] },
        creator: { $nin: expect.arrayContaining([blocked, hiddenCreator]) },
        author: { $nin: [/^Jane Doe$/i] },
        category: { $nin: [/^Business$/i] },
        hashtags: { $nin: [/^#?news$/i, /^#?politics$/i] },
      });
    }
    expect(quotes.find.mock.calls[0][0]).toMatchObject({ category: { $in: [/^Wisdom$/i] } });
    expect(quotes.find.mock.calls[1][0]).toMatchObject({ creator: { $in: [follow] } });

    profile.hashtags = [];
    await feeds.getGlobalFeed({ userId });
    expect(quotes.find.mock.calls[3][0]).toMatchObject({ hashtags: { $nin: [/^#?politics$/i] } });
  });
});
