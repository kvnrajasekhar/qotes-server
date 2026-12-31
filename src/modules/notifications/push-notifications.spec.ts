import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { Types } from 'mongoose';
import { NotificationsService } from './notifications.service';
import { NOTIFICATION_TYPES, REFERENCE_TYPES } from './notification.constants';
import { getIO } from './notification.socket';

jest.mock('./notification.socket', () => ({ getIO: jest.fn() }));

const recipientId = new Types.ObjectId().toString();
const senderId = new Types.ObjectId().toString();
const quoteId = new Types.ObjectId().toString();
const commentId = new Types.ObjectId().toString();

const chain = (rows: unknown) => {
  const q = {
    select: () => q,
    session: () => q,
    populate: () => q,
    sort: () => q,
    limit: () => q,
    lean: async () => rows,
  };
  return q;
};

afterEach(() => {
  jest.restoreAllMocks();
});

function createSetup(tokens: Array<{ token: string }> = []) {
  const pushTokenModel = {
    db: { readyState: 1 },
    findOneAndUpdate: jest.fn(async (_filter: unknown, update: { $set: Record<string, unknown> }, _options?: unknown) => ({
      token: 'ExponentPushToken[abc]',
      platform: String(update.$set.platform),
    })),
    deleteOne: jest.fn(async (_filter?: unknown) => ({ deletedCount: 1 })),
    deleteMany: jest.fn(async (_filter?: unknown) => ({ deletedCount: 1 })),
    find: jest.fn(() => chain(tokens)),
  };
  const userModel = {
    find: () => chain([]),
    findById: jest.fn(() => chain({ _id: senderId, username: 'alice' })),
  };
  const blockModel = { find: () => chain([]) };
  const quoteModel = { distinct: async () => [], find: () => chain([]) };
  const commentModel = { distinct: async () => [], find: () => chain([]) };

  const notificationModel = {
    exists: jest.fn(async (_filter?: unknown) => ({ _id: new Types.ObjectId() }) as { _id: Types.ObjectId } | null),
    find: jest.fn(() => chain([])),
    db: {
      readyState: 1,
      models: { User: userModel, PushToken: pushTokenModel },
      model: (name: string) => {
        if (name === 'User') return userModel;
        if (name === 'Block') return blockModel;
        if (name === 'Quote') return quoteModel;
        if (name === 'Comment') return commentModel;
        if (name === 'PushToken') return pushTokenModel;
        return { distinct: async () => [], find: () => chain([]) };
      },
    },
  };

  const service = new NotificationsService(notificationModel as never, pushTokenModel as never);
  return { service, pushTokenModel, notificationModel, userModel };
}

describe('Push notification registration, dispatch, and cleanup', () => {
  it('registers and removes device tokens scoped to the authenticated user', async () => {
    const { service, pushTokenModel } = createSetup();
    await expect(
      service.registerPushToken(recipientId, 'ExponentPushToken[abc]', 'android')
    ).resolves.toEqual({ token: 'ExponentPushToken[abc]', platform: 'android' });
    expect(pushTokenModel.findOneAndUpdate).toHaveBeenCalledWith(
      { token: 'ExponentPushToken[abc]' },
      { $set: { user: recipientId, platform: 'android' } },
      { upsert: true, new: true, runValidators: true }
    );

    await expect(
      service.removePushToken(recipientId, 'ExponentPushToken[abc]')
    ).resolves.toEqual({ removed: true });
    expect(pushTokenModel.deleteOne).toHaveBeenCalledWith({
      user: recipientId,
      token: 'ExponentPushToken[abc]',
    });
  });

  it('dispatches Expo push payloads with navigation data and cleans up unregistered tokens', async () => {
    const { service, pushTokenModel } = createSetup([
      { token: 'ExponentPushToken[valid]' },
      { token: 'ExponentPushToken[stale]' },
    ]);
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({
        data: [
          { status: 'ok', id: 'ticket-1' },
          { status: 'error', details: { error: 'DeviceNotRegistered' } },
        ],
      }),
    } as Response);

    await service.dispatchPushNotification(recipientId, {
      _id: new Types.ObjectId(),
      recipient: recipientId,
      sender: senderId,
      type: NOTIFICATION_TYPES.COMMENT_QUOTE,
      message: 'Someone commented on your quote',
      referenceId: commentId,
      referenceType: REFERENCE_TYPES.COMMENT,
      metadata: { quoteId },
    } as never);

    expect(fetchSpy).toHaveBeenCalledWith(
      'https://exp.host/--/api/v2/push/send',
      expect.objectContaining({ method: 'POST' })
    );
    const body = JSON.parse(String(fetchSpy.mock.calls[0][1]?.body)) as Array<{
      to: string;
      body: string;
      data: Record<string, string>;
    }>;
    expect(body).toHaveLength(2);
    expect(body[0]).toMatchObject({
      to: 'ExponentPushToken[valid]',
      title: 'Qotes',
      body: 'alice commented on your quote',
      data: {
        type: 'COMMENT_QUOTE',
        quoteId,
        referenceId: commentId,
        referenceType: 'Comment',
        senderUsername: 'alice',
      },
    });
    expect(pushTokenModel.deleteMany).toHaveBeenCalledWith({
      token: { $in: ['ExponentPushToken[stale]'] },
    });
  });

  it('skips push dispatch for self notifications and blocked senders', async () => {
    const { service, notificationModel } = createSetup([{ token: 'ExponentPushToken[valid]' }]);
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true, json: async () => ({ data: [] }) } as Response);
    jest.mocked(getIO).mockReturnValue(null);

    await expect(
      service.sendRealtimeNotification(recipientId, {
        _id: new Types.ObjectId(),
        sender: recipientId,
        type: NOTIFICATION_TYPES.LIKE_QUOTE,
      } as never)
    ).resolves.toBe(false);

    notificationModel.exists.mockResolvedValueOnce(null);
    await expect(
      service.sendRealtimeNotification(recipientId, {
        _id: new Types.ObjectId(),
        sender: senderId,
        type: NOTIFICATION_TYPES.FOLLOW_USER,
        referenceId: senderId,
        referenceType: REFERENCE_TYPES.USER,
      } as never)
    ).resolves.toBe(false);

    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
