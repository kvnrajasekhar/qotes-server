import Quote from '../../models/quote.model';
import Comment from '../../models/comment.model';
import { unavailableUserIds } from '../safety/visibility.util';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isObjectIdOrHexString, Model } from 'mongoose';

import Notification, { INotification } from '../../models/notification.model';
import { NOTIFICATION_CONFIG } from './notification.constants';
import { getIO } from './notification.socket';
import { buildQuoteCursorQuery, processPaginatedResults } from '../../shared/utils/cursor.util';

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

      const notifications = await this.notificationModel
        .find(query)
        .populate('sender', 'username avatarUrl')
        .sort({ createdAt: -1, _id: -1 })
        .limit(sanitizedLimit + 1)
        .lean();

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
      const result = await this.notificationModel.updateMany(
        {
          ...(await this.inboxFilter(userId)),
          isRead: false,
        },
        { isRead: true }
      );

      await this.emitUnreadCount(userId);

      return {
        modifiedCount: result.modifiedCount,
      };
    } catch (error) {
      console.error('Error marking all notifications as read:', error);
      throw error;
    }
  }

  async getUnreadCount(userId: string): Promise<number> {
    try {
      const count = await this.notificationModel.countDocuments({
        ...(await this.inboxFilter(userId)),
        isRead: false,
      });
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
