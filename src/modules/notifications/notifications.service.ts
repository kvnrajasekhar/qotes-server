import Quote from '../../models/quote.model';
import { deletionVisibleNotices } from './deletion-visibility';
import Comment from '../../models/comment.model';
import { unavailableUserIds } from '../safety/visibility.util';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isObjectIdOrHexString, Model, FlattenMaps } from 'mongoose';

import Notification, { INotification } from '../../models/notification.model';
import { NOTIFICATION_CONFIG } from './notification.constants';
import { getIO } from './notification.socket';
import {
  buildQuoteCursorQuery,
  encodeCursor,
  processPaginatedResults,
} from '../../shared/utils/cursor.util';

declare global {
  var userSocketMap: Map<string, Set<string>> | undefined;
}

interface CreateNotificationData {
  recipient: string;
  sender: string;
  type: string;
  message: string;
  referenceId?: string;
  referenceType?: string;
  metadata?: Record<string, unknown>;
}

interface GetNotificationsOptions {
  cursor?: string | null;
  limit?: number;
  unreadOnly?: boolean;
}

@Injectable()
export class NotificationsService {
  constructor(
    @InjectModel(Notification.modelName) private notificationModel: Model<INotification>
  ) {}

  async createNotification({
    recipient,
    sender,
    type,
    message,
    referenceId,
    referenceType,
    metadata = {},
  }: CreateNotificationData) {
    try {
      const notification = await this.notificationModel.create({
        recipient,
        sender,
        type,
        message,
        referenceId,
        referenceType,
        metadata,
      });

      await this.sendRealtimeNotification(recipient, notification);

      return notification;
    } catch (error) {
      console.error('Error creating notification:', error);
      throw error;
    }
  }

  async sendRealtimeNotification(recipientId: string, notification: INotification) {
    try {
      const io = getIO();
      if (!io) {
        console.warn('Socket.IO not initialized, skipping real-time delivery');
        return false;
      }

      if (
        !(await this.notificationModel.exists({
          ...(await this.inboxFilter(recipientId)),
          _id: notification._id,
        }))
      )
        return false;
      if (!(await deletionVisibleNotices(this.notificationModel.db, [notification])).length)
        return false;
      io.to('user:' + recipientId).emit('notification.created', notification);
      io.to('user:' + recipientId).emit('notification:new', notification);
      await this.emitUnreadCount(recipientId);
      return true;
    } catch (error) {
      console.error('Error sending real-time notification:', error);
      return false;
    }
  }

  getUserSocketMap(): Map<string, Set<string>> {
    if (!global.userSocketMap) {
      global.userSocketMap = new Map();
    }
    return global.userSocketMap;
  }

  registerUserSocket(userId: string, socketId: string) {
    const userSocketMap = this.getUserSocketMap();
    if (!userSocketMap.has(userId)) {
      userSocketMap.set(userId, new Set());
    }
    userSocketMap.get(userId)!.add(socketId);
  }

  unregisterUserSocket(userId: string, socketId: string) {
    const userSocketMap = this.getUserSocketMap();
    if (userSocketMap.has(userId)) {
      userSocketMap.get(userId)!.delete(socketId);
      if (userSocketMap.get(userId)!.size === 0) {
        userSocketMap.delete(userId);
      }
    }
  }

  isUserOnline(userId: string): boolean {
    const userSocketMap = this.getUserSocketMap();
    return userSocketMap.has(userId) && userSocketMap.get(userId)!.size > 0;
  }

  private async inboxFilter(userId: string) {
    const blocked = await unavailableUserIds(this.notificationModel.db, userId);
    // shortcut: visibility ID sets suit current volume; use indexed joins if these sets approach BSON limits.
    const hiddenQuotes = await this.notificationModel.db.model(Quote.modelName).distinct('_id', {
      $or: [
        { isHiddenBySystem: true },
        { isHiddenByModerator: true },
        { creator: { $in: blocked } },
      ],
    });
    const hiddenComments = hiddenQuotes.length
      ? await this.notificationModel.db
          .model(Comment.modelName)
          .distinct('_id', { quote: { $in: hiddenQuotes } })
      : [];
    const quoteRefs = [...hiddenQuotes, ...hiddenQuotes.map(String)];
    return {
      recipient: blocked.some(id => String(id) === userId) ? { $exists: false } : userId,
      isDeleted: false,
      sender: { $nin: blocked },
      $nor: [
        { referenceType: 'Quote', referenceId: { $in: hiddenQuotes } },
        { referenceType: 'Comment', referenceId: { $in: hiddenComments } },
        { 'metadata.quoteId': { $in: quoteRefs } },
        { 'metadata.originalQuoteId': { $in: quoteRefs } },
      ],
    };
  }

  private async visibleBatch(filter: Record<string, unknown>, after?: string) {
    const rows = await this.notificationModel
      .find({ ...filter, ...(after && { $and: [buildQuoteCursorQuery(after)] }) })
      .populate('sender', 'username avatarUrl')
      .sort({ createdAt: -1, _id: -1 })
      .limit(100)
      .lean();
    return { rows, visible: await deletionVisibleNotices(this.notificationModel.db, rows) };
  }

  async getNotifications(
    userId: string,
    {
      cursor = null,
      limit = NOTIFICATION_CONFIG.DEFAULT_PAGE_SIZE,
      unreadOnly = false,
    }: GetNotificationsOptions = {}
  ) {
    try {
      if (!Number.isInteger(limit) || limit < 1 || limit > NOTIFICATION_CONFIG.MAX_PAGE_SIZE)
        throw new BadRequestException('Invalid notification page size');
      const sanitizedLimit = limit;

      const query: Record<string, unknown> = {
        ...(await this.inboxFilter(userId)),
      };

      if (unreadOnly) {
        query.isRead = false;
      }

      if (cursor) {
        Object.assign(query, buildQuoteCursorQuery(cursor));
      }

      const notifications: FlattenMaps<INotification>[] = [];
      let after: string | undefined;
      while (notifications.length <= sanitizedLimit) {
        const { rows, visible } = await this.visibleBatch(query, after);
        notifications.push(...visible);
        if (rows.length < 100) break;
        const last = rows[rows.length - 1];
        after = encodeCursor({ createdAt: last.createdAt, _id: String(last._id) });
      }
      notifications.splice(sanitizedLimit + 1);

      const { data, pagination } = processPaginatedResults(notifications, sanitizedLimit, [
        'createdAt',
        '_id',
      ]);

      return {
        notifications: data,
        pagination,
      };
    } catch (error) {
      console.error('Error getting notifications:', error);
      throw error;
    }
  }

  async markAsRead(notificationId: string, userId: string) {
    if (!isObjectIdOrHexString(notificationId))
      throw new BadRequestException('Invalid notification ID');
    try {
      const notification = await this.notificationModel.findOne({
        ...(await this.inboxFilter(userId)),
        _id: notificationId,
      });

      if (!notification) {
        throw new NotFoundException('Notification not found');
      }
      if (!(await deletionVisibleNotices(this.notificationModel.db, [notification])).length)
        throw new NotFoundException('Notification not found');

      if (notification.isRead) {
        await this.emitUnreadCount(userId);
        return notification;
      }

      notification.isRead = true;
      await notification.save();

      await this.emitUnreadCount(userId);

      return notification;
    } catch (error) {
      console.error('Error marking notification as read:', error);
      throw error;
    }
  }

  async markAllAsRead(userId: string) {
    try {
      const filter = { ...(await this.inboxFilter(userId)), isRead: false };
      let modifiedCount = 0;
      let after: string | undefined;
      for (;;) {
        const { rows, visible } = await this.visibleBatch(filter, after);
        if (visible.length)
          modifiedCount += (
            await this.notificationModel.updateMany(
              { _id: { $in: visible.map(row => row._id) }, recipient: userId, isRead: false },
              { isRead: true }
            )
          ).modifiedCount;
        if (rows.length < 100) break;
        const last = rows[rows.length - 1];
        after = encodeCursor({ createdAt: last.createdAt, _id: String(last._id) });
      }

      await this.emitUnreadCount(userId);

      return {
        modifiedCount,
      };
    } catch (error) {
      console.error('Error marking all notifications as read:', error);
      throw error;
    }
  }

  async getUnreadCount(userId: string): Promise<number> {
    // shortcut: page eligible notices for deletion-aware counts; benchmark an indexed join at large inbox volume.
    try {
      const filter = {
        ...(await this.inboxFilter(userId)),
        isRead: false,
      };
      let count = 0;
      let after: string | undefined;
      for (;;) {
        const { rows, visible } = await this.visibleBatch(filter, after);
        count += visible.length;
        if (rows.length < 100) break;
        const last = rows[rows.length - 1];
        after = encodeCursor({ createdAt: last.createdAt, _id: String(last._id) });
      }
      return count;
    } catch (error) {
      console.error('Error getting unread count:', error);
      throw error;
    }
  }

  async emitUnreadCount(userId: string) {
    try {
      const io = getIO();
      if (!io) {
        return;
      }

      const unreadCount = await this.getUnreadCount(userId);
      io.to('user:' + userId).emit('notification:count', { unreadCount });
    } catch (error) {
      console.error('Error emitting unread count:', error);
    }
  }

  async deleteNotification(notificationId: string, userId: string) {
    if (!isObjectIdOrHexString(notificationId))
      throw new BadRequestException('Invalid notification ID');
    try {
      const notification = await this.notificationModel.findOne({
        _id: notificationId,
        recipient: userId,
      });

      if (!notification) {
        throw new NotFoundException('Notification not found');
      }

      notification.isDeleted = true;
      await notification.save();
      await this.emitUnreadCount(userId);

      return notification;
    } catch (error) {
      console.error('Error deleting notification:', error);
      throw error;
    }
  }
}
