import { describe, expect, it, jest } from '@jest/globals';
import { Types } from 'mongoose';
import { CommentsService } from './comments.service';
import { deletionVisible } from '../quotes/deletion-visibility';
import { decodeCursor, encodeCursor } from '../../shared/utils/cursor.util';

jest.mock('../../infrastructure/cache/cache-invalidation.service', () => ({ CacheInvalidationService: class {} }));
jest.mock('../notifications/notifications.service', () => ({ NotificationsService: class {} }));
jest.mock('../quotes/deletion-visibility', () => ({ deletionVisible: jest.fn() }));

const authorId = new Types.ObjectId();
const excluded = new Types.ObjectId();
function row(day: number) {
  const quote = new Types.ObjectId();
  return { _id: new Types.ObjectId(), quote, text: 'తెలుగు\nMy reply', parentComment: null,
    repliesCount: 0, createdAt: new Date(`2026-12-0${day}T12:00:00Z`), isEdited: false, isDeleted: false,
    targetQuote: { _id: quote, creator: new Types.ObjectId(), isRequote: false } };
}
function setup(pages: ReturnType<typeof row>[][]) {
  let page = 0;
  const author = { _id: authorId, username: 'writer', email: 'private@example.com', password: 'private' };
  const users = { collection: { name: 'users' }, findOne: jest.fn(() => ({ select: () => ({ lean: async () => author }) })) };
  const comments = { aggregate: jest.fn((..._args: unknown[]) => ({ option: async () => pages[page++] ?? [] })) };
  const quotes = { collection: { name: 'quotes' }, db: {} };
  const safety = { assertCanInteract: jest.fn(async (..._args: unknown[]) => {}), unavailableUserIds: jest.fn(async () => [excluded]) };
  jest.mocked(deletionVisible).mockImplementation(async (_db, rows) => rows);
  const service = new CommentsService(comments as never, quotes as never, users as never, {} as never, safety as never, {} as never, {} as never);
  return { service, comments, users, safety };
}
describe('profile replies', () => {
  it('returns a compound cursor, original text and only public author fields', async () => {
    const rows = [row(3), row(2), row(1)];
    rows[1].parentComment = new Types.ObjectId() as never;
    const { service, comments } = setup([rows]);
    const result = await service.byUser(String(authorId), { limit: 2 });
    expect(result.comments).toHaveLength(2);
    expect(result.comments[0].text).toBe('తెలుగు\nMy reply');
    expect(result.comments[0].author).not.toHaveProperty('email');
    expect(result.comments[0]).not.toHaveProperty('targetQuote');
    expect(result.comments[1].parentComment).toEqual(rows[1].parentComment);
    expect(decodeCursor(result.pagination.cursor!)).toMatchObject({ _id: String(rows[1]._id), createdAt: rows[1].createdAt.toISOString() });
    const pipeline = comments.aggregate.mock.calls[0][0] as Record<string, unknown>[];
    expect(pipeline).toContainEqual({ $match: expect.objectContaining({ author: authorId, isDeleted: { $ne: true } }) });
    expect(pipeline).toContainEqual({ $match: expect.objectContaining({ 'targetQuote.creator': { $nin: [excluded] }, 'targetQuote.isHiddenByModerator': { $ne: true }, 'targetQuote.isHiddenBySystem': { $ne: true }, 'targetQuote.deletionRequestedAt': { $exists: false } }) });
    expect(pipeline).toContainEqual({ $match: { 'quoteOwner.0': { $exists: true }, 'quoteOwner.deletionRequestedAt': { $exists: false } } });
  });
  it('continues after an entire page is hidden by deleted quote ancestry', async () => {
    const rows = [row(3), row(2)];
    const next = row(1);
    const { service, comments } = setup([rows, [next]]);
    jest.mocked(deletionVisible).mockResolvedValueOnce([]);
    const result = await service.byUser(String(authorId), { limit: 1 });
    expect(result.comments.map(comment => comment._id)).toEqual([next._id]);
    expect(comments.aggregate).toHaveBeenCalledTimes(2);
    expect(result.pagination.hasMore).toBe(false);
  });
  it('uses both cursor fields to page through equal timestamps', async () => {
    const { service, comments } = setup([[]]);
    const cursorId = new Types.ObjectId();
    const createdAt = '2026-12-01T12:00:00.000Z';
    await service.byUser(String(authorId), { cursor: encodeCursor({ createdAt, _id: String(cursorId) }) });
    expect(comments.aggregate.mock.calls[0][0]).toContainEqual({ $match: expect.objectContaining({ $or: [
      { createdAt: { $lt: new Date(createdAt) } },
      { createdAt: new Date(createdAt), _id: { $lt: cursorId } },
    ] }) });
  });
  it('rejects blocked profiles and malformed input without querying replies', async () => {
    const { service, comments, safety } = setup([]);
    await expect(service.byUser('bad', {})).rejects.toThrow('Invalid user ID');
    await expect(service.byUser(String(authorId), { limit: 101 })).rejects.toThrow('page size');
    await expect(service.byUser(String(authorId), { cursor: 'bad' })).rejects.toThrow('cursor');
    safety.assertCanInteract.mockRejectedValueOnce(new Error('Interaction blocked'));
    await expect(service.byUser(String(authorId), {}, String(new Types.ObjectId()))).rejects.toThrow('blocked');
    expect(comments.aggregate).not.toHaveBeenCalled();
  });
});
