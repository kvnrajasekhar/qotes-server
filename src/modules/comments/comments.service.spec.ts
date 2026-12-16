import { describe, expect, it, jest } from '@jest/globals';
import { Types } from 'mongoose';
import { CommentsService } from './comments.service';
import { createHash } from 'crypto';

jest.mock('../../infrastructure/cache/cache-invalidation.service', () => ({ CacheInvalidationService: class {} }));
jest.mock('../notifications/notifications.service', () => ({ NotificationsService: class {} }));

const actor = new Types.ObjectId().toString();
const quoteId = new Types.ObjectId().toString();
const id = new Types.ObjectId();
const quoteOwner = new Types.ObjectId();

function query<T>(value: T) {
  const result = { select: () => result, session: () => result, populate: () => result, lean: async () => value };
  return result;
}

function setup() {
  const session = {};
  const row = { _id: id, quote: new Types.ObjectId(quoteId), author: new Types.ObjectId(actor), text: 'Hello', isDeleted: false, parentComment: null };
  const comments = {
    db: { transaction: jest.fn(async (callback: (value: object) => Promise<unknown>) => callback(session)) },
    findOne: jest.fn((..._args: unknown[]) => query(null as object | null)),
    findById: jest.fn((..._args: unknown[]) => query(row)),
    create: jest.fn(async (..._args: unknown[]) => [row]),
    updateOne: jest.fn(async (..._args: unknown[]) => ({ matchedCount: 1, modifiedCount: 1 })),
    findOneAndUpdate: jest.fn((..._args: unknown[]) => query(row)),
    aggregate: jest.fn((..._args: unknown[]) => ({ option: async () => [] })),
  };
  const quotes = {
    findOne: jest.fn((..._args: unknown[]) => query({ _id: quoteId, creator: quoteOwner })),
    updateOne: jest.fn(async (..._args: unknown[]) => ({ matchedCount: 1 })),
  };
  const users = { exists: (..._args: unknown[]) => ({ session: async () => ({ _id: actor }) }), collection: { name: 'users' } };
  const notifications = { create: jest.fn(async (..._args: unknown[]) => [{ recipient: quoteOwner }]), updateMany: jest.fn(async (..._args: unknown[]) => ({})) };
  const safety = { assertQuoteAvailable: jest.fn(), lockActiveUser: jest.fn(async () => undefined), assertCanInteract: jest.fn(async () => undefined), blockedUserIds: async () => [] };
  const delivery = { sendRealtimeNotification: jest.fn(async () => true) };
  const cache = { emitQuoteUpdated: jest.fn() };
  const service = new CommentsService(comments as never, quotes as never, users as never, notifications as never, safety as never, delivery as never, cache as never);
  return { service, comments, quotes, safety, notifications, row, session, delivery };
}

describe('comment writes', () => {
  it('keeps replies accessible through an anonymous account-deletion tombstone', async () => {
    const s = setup();
    Object.assign(s.row, { author: null, isDeleted: true, text: '' });
    await expect(s.service.replies(String(id), {})).resolves.toMatchObject({ comments: [] });
  });
  it('requires a stable retry key before writing', async () => {
    const { service, comments } = setup();
    await expect(service.create(quoteId, actor, { text: 'Hello' }, '')).rejects.toThrow('Idempotency-Key');
    expect(comments.create).not.toHaveBeenCalled();
  });

  it('replays the original creation response without writing or incrementing counts', async () => {
    const { service, comments, quotes } = setup();
    const response = { _id: String(id), text: 'Hello' };
    const hash = createHash('sha256').update(JSON.stringify([quoteId, null, 'Hello'])).digest('hex');
    comments.findOne.mockReturnValue(query({ requestHash: hash, requestResponse: response }));
    await expect(service.create(quoteId, actor, { text: 'Hello' }, 'intent')).resolves.toEqual(response);
    expect(comments.create).not.toHaveBeenCalled();
    expect(quotes.updateOne).not.toHaveBeenCalled();
  });

  it('rejects the same key with a different payload', async () => {
    const { service, comments } = setup();
    comments.findOne.mockReturnValue(query({ requestHash: 'other', requestResponse: {} }));
    await expect(service.create(quoteId, actor, { text: 'Hello' }, 'intent')).rejects.toThrow('different comment');
    expect(comments.create).not.toHaveBeenCalled();
  });

  it('stores the comment, retry response and counter in one transaction', async () => {
    const { service, comments, quotes, session } = setup();
    await service.create(quoteId, actor, { text: 'Hello' }, 'intent');
    expect(comments.create).toHaveBeenCalledWith([expect.objectContaining({ requestKey: 'intent', quote: quoteId })], { session });
    expect(quotes.updateOne).toHaveBeenCalledWith(expect.any(Object), { $inc: { commentsCount: 1 } }, { session });
    expect(comments.updateOne).toHaveBeenCalledWith({ _id: id }, { $set: { requestResponse: expect.any(Object) } }, { session });
  });

  it('checks blocking before creating a comment', async () => {
    const { service, safety, comments } = setup();
    safety.assertCanInteract.mockRejectedValueOnce(new Error('Interaction blocked'));
    await expect(service.create(quoteId, actor, { text: 'Hello' }, 'intent')).rejects.toThrow('Interaction blocked');
    expect(comments.create).not.toHaveBeenCalled();
  });

  it('rejects a parent from another quote', async () => {
    const { service, row, comments } = setup();
    row.quote = new Types.ObjectId();
    await expect(service.create(quoteId, actor, { text: 'Reply', parentCommentId: String(id) }, 'intent')).rejects.toThrow('root comment');
    expect(comments.create).not.toHaveBeenCalled();
  });

  it('increments the parent and quote counts for a reply in the same transaction', async () => {
    const { service, comments, quotes, session } = setup();
    await service.create(quoteId, actor, { text: 'Reply', parentCommentId: String(id) }, 'reply-intent');
    expect(comments.updateOne).toHaveBeenCalledWith({ _id: String(id), isDeleted: { $ne: true } }, { $inc: { repliesCount: 1 } }, { session });
    expect(quotes.updateOne).toHaveBeenCalledWith(expect.any(Object), { $inc: { commentsCount: 1 } }, { session });
  });

  it('returns no success or socket event when the quote disappears during creation', async () => {
    const { service, quotes, delivery } = setup();
    quotes.updateOne.mockResolvedValueOnce({ matchedCount: 0 });
    await expect(service.create(quoteId, actor, { text: 'Hello' }, 'intent')).rejects.toThrow('Quote not found');
    expect(delivery.sendRealtimeNotification).not.toHaveBeenCalled();
  });

  it('reads legacy comments without exposing their retry metadata or deleted text', async () => {
    const { service, comments } = setup();
    comments.aggregate.mockReturnValueOnce({ option: async () => [{ _id: id, isDeleted: true, text: 'old text' }] } as never);
    const page = await service.list(quoteId, {});
    expect(page.comments[0].text).toBeNull();
    const pipeline = comments.aggregate.mock.calls[0][0] as object[];
    expect(pipeline[pipeline.length - 1]).toHaveProperty('$project');
    expect(JSON.stringify(pipeline[pipeline.length - 1])).not.toContain('requestResponse');
  });

  it('rejects editing another author’s comment', async () => {
    const { service, row, comments } = setup();
    row.author = new Types.ObjectId();
    await expect(service.edit(String(id), actor, 'Changed')).rejects.toThrow('Cannot edit');
    expect(comments.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('deletes once and keeps repeated deletes from decrementing counts', async () => {
    const { service, quotes, comments } = setup();
    comments.updateOne.mockResolvedValueOnce({ matchedCount: 1, modifiedCount: 0 });
    await service.remove(String(id), actor);
    expect(quotes.updateOne).not.toHaveBeenCalled();
    await service.remove(String(id), actor);
    expect(quotes.updateOne).toHaveBeenCalledTimes(1);
  });

  it('moderator removal uses the same counters and hides Activity without requiring the comment author', async () => {
    const s = setup(); s.row.author = new Types.ObjectId();
    await s.service.removeForModeration(String(id), s.session as never);
    expect(s.comments.updateOne).toHaveBeenCalledWith({ _id: String(id), isDeleted: { $ne: true } }, expect.objectContaining({ $set: expect.objectContaining({ text: '', isDeleted: true }) }), { session: s.session });
    expect(s.quotes.updateOne).toHaveBeenCalledWith({ _id: s.row.quote, commentsCount: { $gt: 0 } }, { $inc: { commentsCount: -1 } }, { session: s.session });
    expect(s.notifications.updateMany).toHaveBeenCalledWith({ referenceId: id, referenceType: 'Comment' }, { $set: { isDeleted: true } }, { session: s.session });
    expect(s.safety.lockActiveUser).not.toHaveBeenCalled();
  });

  it('does not replay a removed comment creation response', async () => {
    const s = setup();
    s.comments.findOne.mockReturnValueOnce(query({ isDeleted: true, requestResponse: { text: 'removed text' } }));
    await expect(s.service.create(quoteId, actor, { text: 'Hello' }, 'intent')).rejects.toThrow('Comment was removed');
    expect(s.comments.create).not.toHaveBeenCalled();
  });

  it('records notifications inside the transaction and delivers only after commit', async () => {
    const previous = process.env.NOTIFICATIONS_ENABLED;
    process.env.NOTIFICATIONS_ENABLED = 'true';
    try {
      const { service, notifications, delivery, session } = setup();
      await service.create(quoteId, actor, { text: 'Hello' }, 'intent');
      expect(notifications.create).toHaveBeenCalledWith([expect.objectContaining({ type: 'COMMENT_QUOTE' })], { session });
      expect(delivery.sendRealtimeNotification).toHaveBeenCalledTimes(1);
    } finally {
      if (previous === undefined) delete process.env.NOTIFICATIONS_ENABLED;
      else process.env.NOTIFICATIONS_ENABLED = previous;
    }
  });
});
