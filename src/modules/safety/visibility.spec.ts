import Quote from '../../models/quote.model';
import { getIO } from '../notifications/notification.socket';
import { describe, expect, it, jest } from '@jest/globals';
import { Types } from 'mongoose';
import { unavailableUserIds } from './visibility.util';
import { FeedsService } from '../feeds/feeds.service';
import { QuotesService } from '../quotes/quotes.service';
import { UsersService } from '../users/users.service';
import { CollectionsService } from '../collections/collections.service';
import { ReactionsService } from '../reactions/reactions.service';
import { NotificationsService } from '../notifications/notifications.service';
import notificationService from '../notifications/notification.service';
import User from '../../models/user.model';
import Block from '../../models/block.model';
import Notification from '../../models/notification.model';

jest.mock('../../infrastructure/cache/cache-invalidation.service', () => ({ CacheInvalidationService: class {} }));
jest.mock('../../shared/utils/redis.utils', () => ({ redis: {}, RedisKeys: {}, CacheTTL: {} }));
jest.mock('../notifications/notification.socket', () => ({ getIO: jest.fn() }));
const actor = String(new Types.ObjectId());
const banned = new Types.ObjectId();
const blocked = new Types.ObjectId();
function query(rows: unknown[]) { const q = { sort: () => q, limit: () => q, select: () => q, populate: () => q, session: () => q, lean: async () => rows }; return q; }
const safety = { unavailableUserIds: async () => [banned, blocked], isBlocked: async () => false, assertCanInteract: async () => {}, assertQuoteAvailable: async () => {} };
const viewer = { serialize: async (rows: unknown[]) => rows };

describe('shared banned-account visibility', () => {
  it('combines fresh bans and bidirectional blocks without filtering guests by another viewer', async () => {
    const users = { find: jest.fn((..._args: unknown[]) => query([{ _id: banned }])) };
    const blocks = { find: jest.fn((..._args: unknown[]) => query([{ blocker: actor, blocked }, { blocker: banned, blocked: actor }])) };
    const db = { model: (name: string) => name === 'User' ? users : blocks };
    expect(await unavailableUserIds(db as never)).toEqual([banned]);
    expect(blocks.find).not.toHaveBeenCalled();
    expect(await unavailableUserIds(db as never, actor)).toEqual([banned, blocked]);
    expect(users.find).toHaveBeenCalledWith({ isBanned: true });
    expect(blocks.find).toHaveBeenCalledWith({ $or: [{ blocker: actor }, { blocked: actor }] });
  });
  it('excludes banned creators from guest and signed-in feeds before sorting and limiting', async () => {
    const quotes = { find: jest.fn((..._args: unknown[]) => query([])) };
    const follows = { find: () => query([{ following: new Types.ObjectId() }]) };
    const users = { findById: () => ({ select: () => query([{ preferences: {} }]) }), exists: jest.fn(async (..._args: unknown[]) => null) };
    const preferences = { find: () => query([]) };
    const feeds = new FeedsService(quotes as never, follows as never, safety as never, viewer as never, users as never, preferences as never);
    await feeds.getGlobalFeed({});
    await feeds.getGlobalFeed({ userId: actor });
    await feeds.getFollowingFeed({ userId: actor });
    await feeds.getDiscoverFeed({ userId: actor });
    for (const [filter] of quotes.find.mock.calls) expect(filter).toMatchObject({ creator: { $nin: expect.arrayContaining([banned, blocked]) }, isHiddenBySystem: { $ne: true } });
    await expect(feeds.getUserQuotes({ targetUserId: String(banned) })).rejects.toMatchObject({ status: 404 });
    expect(users.exists).toHaveBeenCalledWith({ _id: String(banned), isBanned: { $ne: true } });
  });
  it('filters quote detail and list counts with the same banned-creator rule', async () => {
    const quotes = { find: jest.fn((..._args: unknown[]) => query([])), findOne: jest.fn((..._args: unknown[]) => ({ populate: () => ({ lean: async () => null }) })), countDocuments: jest.fn(async (..._args: unknown[]) => 0) };
    const service = new QuotesService(quotes as never, {} as never, {} as never, {} as never, {} as never, safety as never, viewer as never, {} as never);
    await service.getAllQuotes();
    expect(quotes.find).toHaveBeenCalledWith({ creator: { $nin: [banned, blocked] }, isHiddenBySystem: { $ne: true }, isHiddenByModerator: { $ne: true }, deletionRequestedAt: { $exists: false } });
    expect(quotes.countDocuments).toHaveBeenCalledWith({ creator: { $nin: [banned, blocked] }, isHiddenBySystem: { $ne: true }, isHiddenByModerator: { $ne: true }, deletionRequestedAt: { $exists: false } });
    await expect(service.getQuoteById(String(new Types.ObjectId()))).rejects.toMatchObject({ status: 404 });
    expect(quotes.findOne).toHaveBeenCalledWith(expect.objectContaining({ creator: { $nin: [banned, blocked] } }));
  });
  it('hides banned profile and graph targets, and excludes banned public suggestions', async () => {
    const users = { findOne: jest.fn((..._args: unknown[]) => ({ select: () => ({ lean: async () => null }) })), exists: jest.fn(async (..._args: unknown[]) => null), find: jest.fn((..._args: unknown[]) => query([])) };
    const service = new UsersService(users as never, {} as never, {} as never, {} as never, {} as never, {} as never, safety as never, viewer as never);
    await expect(service.getUserByUsername('banned')).rejects.toMatchObject({ status: 404 });
    expect(users.findOne).toHaveBeenCalledWith({ username: 'banned', isBanned: { $ne: true } });
    await service.getSuggestedUsers({});
    expect(users.find).toHaveBeenCalledWith({ isBanned: { $ne: true } });
    await expect(service.getFollowing({ userId: String(banned), currentUserId: actor })).rejects.toMatchObject({ status: 404 });
    await expect(service.getFollowers({ userId: String(banned), currentUserId: actor })).rejects.toMatchObject({ status: 404 });
    await expect(service.getUserRequotes({ userId: String(banned), viewerId: actor })).rejects.toMatchObject({ status: 404 });
  });
  it('applies the banned-creator rule before bookmark pagination', async () => {
    const collection = { _id: new Types.ObjectId(), owner: actor };
    const collections = { findOne: () => ({ lean: async () => collection }) };
    const items = { aggregate: jest.fn(async (..._args: unknown[]) => []) };
    const quotes = { collection: { name: 'quotes' }, populate: async (rows: unknown[]) => rows };
    const service = new CollectionsService(collections as never, items as never, quotes as never, viewer as never, safety as never, {} as never);
    await service.getItems(actor, String(collection._id));
    const pipeline = items.aggregate.mock.calls[0][0] as Record<string, unknown>[];
    const match = pipeline.findIndex(stage => JSON.stringify(stage).includes('quote.creator'));
    const limit = pipeline.findIndex(stage => '$limit' in stage);
    expect(pipeline[match]).toEqual({ $match: { 'quote.isHiddenBySystem': { $ne: true }, 'quote.isHiddenByModerator': { $ne: true }, 'quote.deletionRequestedAt': { $exists: false }, 'quote.creator': { $nin: [banned, blocked] } } });
    expect(match).toBeLessThan(limit);
  });
  it('filters banned reaction participants and banned quote creators for guests', async () => {
    const quotes = { findOne: jest.fn((..._args: unknown[]) => ({ select: () => ({ lean: async () => ({ _id: new Types.ObjectId() }) }) })) };
    const reactions = { aggregate: jest.fn(async (..._args: unknown[]) => []), countDocuments: async () => 0 };
    const service = new ReactionsService(reactions as never, quotes as never, {} as never, safety as never, {} as never);
    await service.getReactionUsers({ quoteId: String(new Types.ObjectId()) });
    expect(quotes.findOne).toHaveBeenCalledWith(expect.objectContaining({ creator: { $nin: [banned, blocked] } }));
    const pipeline = reactions.aggregate.mock.calls[0][0] as Record<string, unknown>[];
    expect(pipeline[0]).toMatchObject({ $match: { user: { $nin: [banned, blocked] } } });
    expect(pipeline).toContainEqual({ $match: { 'user.isBanned': { $ne: true } } });
  });
  it('uses the same sender visibility for REST and legacy socket unread counts', async () => {
    const users = jest.spyOn(User, 'find').mockReturnValue(query([{ _id: banned }]) as never);
    const blocks = jest.spyOn(Block, 'find').mockReturnValue(query([{ blocker: actor, blocked }]) as never);
    const count = jest.spyOn(Notification, 'find').mockReturnValue(query([]) as never);
    const hidden = jest.spyOn(Quote, 'distinct').mockResolvedValue([] as never);
    try {
      await new NotificationsService(Notification).getUnreadCount(actor);
      await notificationService.getUnreadCount(actor);
      for (const [filter] of count.mock.calls as unknown as unknown[][]) expect(filter).toMatchObject({ recipient: actor, sender: { $nin: [banned, blocked] } });
      expect(count).toHaveBeenCalledTimes(2);
    } finally { users.mockRestore(); blocks.mockRestore(); count.mockRestore(); hidden.mockRestore(); }
  });
});


describe('socket delivery visibility', () => {
  it('suppresses banned senders and recipients while preserving delivery for available accounts', async () => {
    const users = jest.spyOn(User, 'find').mockReturnValue(query([{ _id: banned }]) as never);
    const blocks = jest.spyOn(Block, 'find').mockReturnValue(query([]) as never);
    const hidden = jest.spyOn(Quote, 'distinct').mockResolvedValue([] as never);
    const exists = jest.spyOn(Notification, 'exists').mockResolvedValue({ _id: new Types.ObjectId(actor) });
    const count = jest.spyOn(Notification, 'find').mockReturnValue(query([]) as never);
    const emit = jest.fn();
    const to = jest.fn(() => ({ emit }));
    jest.mocked(getIO).mockReturnValue({ to } as never);
    const service = new NotificationsService(Notification);
    service.registerUserSocket(actor, 'visibility-test-socket');
    try {
      exists.mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockResolvedValueOnce(null);
      const notice = { _id: actor, sender: banned } as never;
      expect(await service.sendRealtimeNotification(actor, notice)).toBe(false);
      expect(await notificationService.sendRealtimeNotification(actor, notice)).toBe(false);
      expect(to).not.toHaveBeenCalled();
      expect(await service.sendRealtimeNotification(String(banned), { sender: actor } as never)).toBe(false);
      expect(await notificationService.sendRealtimeNotification(String(banned), { sender: actor } as never)).toBe(false);
      expect(await service.sendRealtimeNotification(actor, { sender: actor } as never)).toBe(true);
      expect(await notificationService.sendRealtimeNotification(actor, { sender: actor } as never)).toBe(true);
      expect(emit).toHaveBeenCalledTimes(6);
    } finally { service.unregisterUserSocket(actor, 'visibility-test-socket'); users.mockRestore(); blocks.mockRestore(); jest.mocked(getIO).mockReset(); hidden.mockRestore(); exists.mockRestore(); count.mockRestore(); }
  });
});
