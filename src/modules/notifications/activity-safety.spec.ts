import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { Types } from 'mongoose';
import { NotificationsService } from './notifications.service';
import { writeActivity } from './activity.util';
import { UsersService } from '../users/users.service';
import { PreferencesService } from '../preferences/preferences.service';
import { AccountDeletionService } from '../users/account-deletion.service';
import { decodeCursor, encodeCursor } from '../../shared/utils/cursor.util';

jest.mock('./notification.socket', () => ({ getIO: () => undefined }));
jest.mock('../../infrastructure/cache/cache-invalidation.service', () => ({ CacheInvalidationService: class {} }));
jest.mock('../../shared/utils/redis.utils', () => ({ redis: {}, RedisKeys: {}, CacheTTL: {} }));
const actor = new Types.ObjectId().toString();
const peer = new Types.ObjectId().toString();
const priorFlag = process.env.NOTIFICATIONS_ENABLED;
afterEach(() => { if (priorFlag === undefined) delete process.env.NOTIFICATIONS_ENABLED; else process.env.NOTIFICATIONS_ENABLED = priorFlag; });
const chain = (rows: unknown[]) => { const q = { sort: () => q, select: () => q, session: () => q, limit: () => q, populate: jest.fn((..._args: unknown[]) => q), lean: async () => rows }; return q; };

describe('Activity persistence and inbox boundaries', () => {
 it('writes inside the action session, skips self/disabled/deleted recipients, and propagates failures', async () => {
  process.env.NOTIFICATIONS_ENABLED = 'true';
  const session = {};
  const create = jest.fn(async (..._args: unknown[]) => [{ _id: 'n1' }]);
  const updateOne = jest.fn(async (..._args: unknown[]) => ({ matchedCount: 1 }));
  const db = { model: (name: string) => name === 'User' ? { updateOne } : { create } };
  const data = { recipient: peer, sender: actor, type: 'FOLLOW_USER', message: 'followed', referenceId: actor, referenceType: 'User' };
  await writeActivity(db as never, session as never, data);
  expect(create).toHaveBeenCalledWith([data], { session });
  create.mockClear();
  await writeActivity(db as never, session as never, { ...data, recipient: actor });
  process.env.NOTIFICATIONS_ENABLED = 'false';
  await writeActivity(db as never, session as never, data);
  expect(create).not.toHaveBeenCalled();
  process.env.NOTIFICATIONS_ENABLED = 'true';
  updateOne.mockResolvedValueOnce({ matchedCount: 0 });
  await writeActivity(db as never, session as never, data);
  expect(create).not.toHaveBeenCalled();
  create.mockRejectedValueOnce(new Error('inbox write failed'));
  await expect(writeActivity(db as never, session as never, data)).rejects.toThrow('inbox write failed');
 });
 it('uses an ID tie-breaker and the same block filter for rows and unread count', async () => {
  const createdAt = new Date('2026-12-11T10:00:00Z');
  const ids = [new Types.ObjectId(), new Types.ObjectId()];
  const find = jest.fn((..._args: unknown[]) => chain(ids.map(_id => ({ _id, createdAt }))));
  const countDocuments = jest.fn(async (..._args: unknown[]) => 2);
  const model = { find, countDocuments, db: { model: (name: string) => ({ distinct: async () => [], find: () => chain(name === 'User' ? [] : [{ blocker: actor, blocked: peer }]) }) } };
  const service = new NotificationsService(model as never);
  const page = await service.getNotifications(actor, { limit: 1 });
  expect(decodeCursor(page.pagination.cursor!)).toEqual({ createdAt: createdAt.toISOString(), _id: String(ids[0]) });
  await service.getNotifications(actor, { cursor: page.pagination.cursor!, limit: 1 });
  expect(find.mock.calls[1][0]).toMatchObject({ recipient: actor, sender: { $nin: [peer] }, $or: expect.any(Array) });
  await service.getUnreadCount(actor);
  expect(countDocuments).toHaveBeenCalledWith(expect.objectContaining({ recipient: actor, sender: { $nin: [peer] }, isDeleted: false, isRead: false }));
  await expect(service.getNotifications(actor, { cursor: 'bad' })).rejects.toThrow('Invalid quote cursor');
  await expect(service.markAsRead('bad', actor)).rejects.toThrow('Invalid notification ID');
 });
 it('keeps read and dismiss writes scoped to their recipient and updates the badge', async () => {
  const notice = { isRead: false, isDeleted: false, save: jest.fn(async () => ({})) };
  const findOne = jest.fn(async (..._args: unknown[]) => notice);
  const service = new NotificationsService({ findOne, db: { model: () => ({ distinct: async () => [], find: () => chain([]) }) } } as never);
  const emit = jest.spyOn(service, 'emitUnreadCount').mockResolvedValue(undefined);
  await service.markAsRead(peer, actor);
  expect(findOne).toHaveBeenCalledWith(expect.objectContaining({ _id: peer, recipient: actor, isDeleted: false }));
  await service.deleteNotification(peer, actor);
  expect(findOne).toHaveBeenCalledWith({ _id: peer, recipient: actor });
  expect(emit).toHaveBeenCalledTimes(2);
 });
});

describe('follow graph consistency', () => {
 it('does not reuse default suggestion pages for a different requested limit', async () => {
  const follows = { find: () => ({ select: () => ({ lean: async () => [] }) }), aggregate: async (pipeline: Array<Record<string, unknown>>) => Array.from({ length: pipeline.find(stage => stage.$limit)?.$limit as number }, () => ({ _id: peer })) };
  const cache = { getSuggestedUsers: jest.fn(async (_id: string, factory: () => Promise<unknown[]>) => factory()) };
  const service = new UsersService({} as never, follows as never, {} as never, {} as never, cache as never, {} as never, { unavailableUserIds: async () => [] } as never, {} as never);
  expect(await service.getSuggestedUsers({ userId: actor, limit: 8 })).toHaveLength(8);
  expect(await service.getSuggestedUsers({ userId: actor, limit: 1 })).toHaveLength(1);
  expect(await service.getSuggestedUsers({ userId: actor, limit: 50 })).toHaveLength(50);
  expect(cache.getSuggestedUsers).toHaveBeenCalledTimes(1);
 });
 it('preserves lean user fields and skips missing or excluded users', async () => {
  const user = { _id: peer, username: 'writer', bio: 'Public bio' };
  const pageQuery = chain([{ _id: new Types.ObjectId(), follower: user, following: user }, { _id: new Types.ObjectId(), follower: null, following: null }]);
  const follows = { find: jest.fn((..._args: unknown[]) => pageQuery) };
  const safety = { assertCanInteract: jest.fn(), unavailableUserIds: async () => [] };
  const service = new UsersService({ exists: async () => ({ _id: actor }) } as never, follows as never, {} as never, {} as never, {} as never, {} as never, safety as never, {} as never);
  const followers = await service.getFollowers({ userId: actor });
  expect(followers.users).toEqual([{ ...user, isFollowing: false }]);
  const following = await service.getFollowing({ userId: actor });
  expect(following.following).toEqual([{ ...user, followsYou: false }]);
  await service.getFollowers({ userId: actor, currentUserId: peer });
  expect(safety.assertCanInteract).toHaveBeenCalledWith(peer, actor);
  expect(pageQuery.populate).toHaveBeenCalledWith(expect.objectContaining({ match: { _id: { $nin: [] }, isBanned: { $ne: true } } }));
  await expect(service.getFollowing({ userId: actor, cursor: encodeCursor({ _id: 'bad' }) })).rejects.toThrow('Invalid cursor');
 });
 it('sets follow intent idempotently and removes obsolete notifications on unfollow', async () => {
  process.env.NOTIFICATIONS_ENABLED = 'true';
  const session = {};
  let followed = false;
  const notices = { create: jest.fn(async (..._args: unknown[]) => [{ recipient: peer }]), deleteMany: jest.fn(async (..._args: unknown[]) => ({})) };
  const updates: unknown[] = [];
  const users = { updateOne: async () => ({ matchedCount: 1 }), exists: () => ({ session: async () => ({ _id: peer }) }), findOneAndUpdate: (_filter: unknown, update: unknown) => { updates.push(update); return { lean: async () => ({ stats: { followerCount: Number(followed), followingCount: Number(followed) } }) }; } };
  const follows = { db: { model: (name: string) => name === 'User' ? users : notices, transaction: async (fn: (session: object) => unknown) => fn(session) }, exists: () => ({ session: async () => followed ? {} : null }), deleteOne: jest.fn(async (..._args: unknown[]) => { const deletedCount = Number(followed); followed = false; return { deletedCount }; }), create: jest.fn(async (..._args: unknown[]) => { followed = true; }) };
  const safety = { assertCanInteract: async () => {}, lockActiveUser: async () => {} };
  const service = new UsersService(users as never, follows as never, {} as never, {} as never, {} as never, { emitFollowToggled: () => {} } as never, safety as never, {} as never);
  expect((await service.setFollow(actor, peer, true)).followed).toBe(true);
  expect((await service.setFollow(actor, peer, true)).followerCount).toBe(1);
  expect(follows.create).toHaveBeenCalledTimes(1);
  expect(notices.create).toHaveBeenCalledTimes(1);
  expect(notices.create).toHaveBeenCalledWith([expect.objectContaining({ sender: actor, recipient: peer, type: 'FOLLOW_USER' })], { session });
  expect((await service.setFollow(actor, peer, false)).followed).toBe(false);
  expect((await service.setFollow(actor, peer, false)).followerCount).toBe(0);
  expect(notices.deleteMany).toHaveBeenCalledTimes(1);
  expect(notices.deleteMany).toHaveBeenCalledWith({ recipient: peer, sender: actor, type: 'FOLLOW_USER' }, { session });
  expect(updates[2]).toEqual({ $inc: { 'stats.followingCount': 0 } });
  expect(updates[6]).toEqual({ $inc: { 'stats.followingCount': -0 } });
  await expect(service.setFollow(actor, peer, undefined as never)).rejects.toThrow('followed must be a boolean');
 });
});

describe('safety preference and deletion ownership', () => {
 it('locks active actors and targets when saving an exclusion and rejects deleted targets', async () => {
  const session = {};
  const active = { updateOne: jest.fn(async (..._args: unknown[]) => ({ matchedCount: 1 })) };
  const target = { updateOne: jest.fn(async (..._args: unknown[]) => ({ matchedCount: 1 })) };
  const model = { db: { model: (name: string) => name === 'User' ? active : target, transaction: async (fn: (session: object) => unknown) => fn(session) }, updateOne: jest.fn(async (..._args: unknown[]) => ({})) };
  const service = new PreferencesService(model as never);
  await service.savePreference({ userId: actor, type: 'QUOTE', targetId: peer });
  expect(model.updateOne).toHaveBeenCalledWith({ userId: actor, type: 'QUOTE', targetId: peer }, expect.any(Object), { upsert: true, session });
  target.updateOne.mockResolvedValueOnce({ matchedCount: 0 });
  await expect(service.savePreference({ userId: actor, type: 'QUOTE', targetId: peer })).rejects.toThrow('Preference target not found');
 });
 it('only deletes an exclusion owned by the caller and rejects malformed IDs', async () => {
  const deleteOne = jest.fn(async (..._args: unknown[]) => ({}));
  const service = new PreferencesService({ deleteOne } as never);
  await service.remove(actor, peer);
  expect(deleteOne).toHaveBeenCalledWith({ _id: peer, userId: actor });
  await expect(service.remove(actor, 'bad')).rejects.toThrow('Invalid preference ID');
 });
 it('hides nested echoes on account deletion while retaining commentary ancestry', async () => {
  const session = {};
  const root = new Types.ObjectId();
  const child = new Types.ObjectId();
  const nested = new Types.ObjectId();
  const quoteRows = [[{ _id: root }], [{ _id: child }], [{ _id: nested }], []];
  const models = new Map<string, any>();
  for (const name of ['Quote', 'Follow', 'CollectionItem', 'Reaction', 'Collection', 'Comment', 'Notification', 'Block', 'UserContentPreference', 'Report', 'ReportStats', 'Token', 'ReactionToggle']) models.set(name, { find: () => chain(name === 'Quote' ? quoteRows.shift() ?? [] : []), deleteMany: jest.fn(async () => ({})), updateOne: jest.fn(async () => ({})), distinct: () => ({ session: async () => [] }), updateMany: jest.fn(async () => ({})) });
  const users = { db: { model: (name: string) => models.get(name), transaction: async (fn: (session: object) => unknown) => fn(session) }, findOneAndDelete: () => ({ select: () => ({ lean: async () => ({ avatarUrl: null }) }) }) };
  const cache = { emitUserDeleted: jest.fn(), emitQuoteDeleted: jest.fn(), emitQuoteUpdated: jest.fn() };
  const service = new AccountDeletionService(users as never, {} as never, cache as never);
  await service.delete(actor);
  expect(models.get('Quote').updateMany).toHaveBeenCalledTimes(1);
  expect(models.get('Quote').updateMany).toHaveBeenCalledWith({ _id: { $in: [child, nested] } }, { $set: { isHiddenBySystem: true } }, { session });
  expect(cache.emitQuoteDeleted).toHaveBeenCalledWith(String(root), actor);
  expect(cache.emitQuoteUpdated).toHaveBeenCalledWith(String(child));
  expect(cache.emitQuoteUpdated).toHaveBeenCalledWith(String(nested));
  expect(models.get('Notification').deleteMany).toHaveBeenCalledWith(expect.objectContaining({ $or: expect.arrayContaining([{ 'metadata.quoteId': { $in: [root, child, nested].map(String) } }]) }), { session });
 });
 it('decrements report totals for surviving targets and clears reaction replay records on account deletion', async () => {
  const session = {};
  const models = new Map<string, { find: (...args: unknown[]) => ReturnType<typeof chain>; deleteMany: ReturnType<typeof jest.fn>; updateOne: ReturnType<typeof jest.fn>; distinct: (...args: unknown[]) => { session: () => Promise<unknown[]> }; updateMany: ReturnType<typeof jest.fn> }>();
  for (const name of ['Quote', 'Follow', 'CollectionItem', 'Reaction', 'Collection', 'Comment', 'Notification', 'Block', 'UserContentPreference', 'Report', 'ReportStats', 'Token', 'ReactionToggle']) models.set(name, { find: () => chain(name === 'Report' ? [{ targetId: peer }] : []), deleteMany: jest.fn(async () => ({})), updateOne: jest.fn(async () => ({})), distinct: () => ({ session: async () => [] }), updateMany: jest.fn(async () => ({})) });
  const users = { db: { model: (name: string) => models.get(name), transaction: async (fn: (session: object) => unknown) => fn(session) }, findOneAndDelete: () => ({ select: () => ({ lean: async () => ({ avatarUrl: null }) }) }) };
  const service = new AccountDeletionService(users as never, {} as never, { emitUserDeleted: () => {} } as never);
  await service.delete(actor);
  expect(models.get('ReportStats')!.updateOne).toHaveBeenCalledWith({ targetId: peer, totalReports: { $gt: 0 } }, { $inc: { totalReports: -1 } }, { session });
  expect(models.get('ReactionToggle')!.deleteMany).toHaveBeenCalledWith({ $or: [{ user: new Types.ObjectId(actor) }, { quote: { $in: [] } }] }, { session });
 });
});
