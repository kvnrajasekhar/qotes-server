import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { Types } from 'mongoose';
import Notification from '../../models/notification.model';
import User from '../../models/user.model';
import Block from '../../models/block.model';
import Quote from '../../models/quote.model';
import Comment from '../../models/comment.model';
import { NotificationsService } from './notifications.service';
import legacy from './notification.service';
import { publishActivity } from './activity.util';
import { getIO } from './notification.socket';

jest.mock('./notification.socket', () => ({ getIO: jest.fn() }));
const actor = String(new Types.ObjectId());
const hidden = new Types.ObjectId();
const comment = new Types.ObjectId();
function query(rows: unknown[]) {
  const q = { select: () => q, session: () => q, populate: () => q, sort: () => q, limit: () => q, lean: async () => rows };
  return q;
}
afterEach(() => jest.restoreAllMocks());
function setup() {
  jest.spyOn(User, 'find').mockReturnValue(query([]) as never);
  jest.spyOn(Block, 'find').mockReturnValue(query([]) as never);
  jest.spyOn(Quote, 'distinct').mockResolvedValue([hidden] as never);
  jest.spyOn(Comment, 'distinct').mockResolvedValue([comment] as never);
  const count = jest.spyOn(Notification, 'countDocuments').mockResolvedValue(2 as never);
  const find = jest.spyOn(Notification, 'find').mockImplementation(((filter: Record<string, unknown>) => query(filter.isRead === false ? [{ _id: new Types.ObjectId(), createdAt: new Date() }, { _id: new Types.ObjectId(), createdAt: new Date() }] : [])) as never);
  const emit = jest.fn();
  const to = jest.fn((_room: string) => ({ emit }));
  jest.mocked(getIO).mockReturnValue({ to } as never);
  return { count, find, emit, to, service: new NotificationsService(Notification) };
}

describe('Activity destination visibility and badge parity', () => {
  it('filters quote, comment and metadata links before paging and uses the same filter for socket counts', async () => {
    const { service, find, emit, to } = setup();
    await service.getNotifications(actor, { limit: 1 });
    expect((find.mock.calls as unknown as unknown[][])[0][0]).toMatchObject({ $nor: [
      { referenceType: 'Quote', referenceId: { $in: [hidden] } },
      { referenceType: 'Comment', referenceId: { $in: [comment] } },
      { 'metadata.quoteId': { $in: [hidden, String(hidden)] } },
      { 'metadata.originalQuoteId': { $in: [hidden, String(hidden)] } },
    ] });
    expect(await service.getUnreadCount(actor)).toBe(2);
    await legacy.emitUnreadCount(actor);
    const calls = find.mock.calls as unknown as unknown[][];
    expect(calls[1][0]).toEqual(calls[2][0]);
    expect(to).toHaveBeenCalledWith('user:' + actor);
    expect(emit).toHaveBeenCalledWith('notification:count', { unreadCount: 2 });
  });

  it('does not publish persisted notices that became invisible, including transactional Activity', async () => {
    const { service, emit } = setup();
    const exists = jest.spyOn(Notification, 'exists').mockResolvedValue(null);
    const event = { _id: new Types.ObjectId(), recipient: actor, sender: hidden } as never;
    expect(await service.sendRealtimeNotification(actor, event)).toBe(false);
    const delivery = jest.spyOn(legacy, 'sendRealtimeNotification').mockResolvedValue(false);
    publishActivity(event);
    expect(delivery).toHaveBeenCalledWith(actor, event);
    expect(exists).toHaveBeenCalledWith(expect.objectContaining({ $nor: expect.any(Array) }));
    expect(emit).not.toHaveBeenCalled();
  });

  it('emits a recomputed count after delivery, read-all and dismissal through either adapter', async () => {
    const { service, emit } = setup();
    jest.spyOn(Notification, 'exists').mockResolvedValue({ _id: hidden });
    jest.spyOn(Notification, 'updateMany').mockResolvedValue({ modifiedCount: 1 } as never);
    jest.spyOn(Notification, 'findOne').mockResolvedValue({ isDeleted: false, save: async () => {} } as never);
    await service.sendRealtimeNotification(actor, { _id: hidden } as never);
    await legacy.markAllAsRead(actor);
    await legacy.deleteNotification(String(hidden), actor);
    expect(emit.mock.calls.filter(([event]) => event === 'notification:count')).toHaveLength(3);
    expect(emit).toHaveBeenCalledWith('notification:count', { unreadCount: 2 });
  });
});
