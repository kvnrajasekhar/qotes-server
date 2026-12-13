import Notification from '../../models/notification.model';
import { NotificationsService } from './notifications.service';

// Resolve lazily because the socket module also imports this adapter.
const service = () => new NotificationsService(Notification);
export default {
  createNotification: (...args: Parameters<NotificationsService['createNotification']>) =>
    service().createNotification(...args),
  sendRealtimeNotification: (
    ...args: Parameters<NotificationsService['sendRealtimeNotification']>
  ) => service().sendRealtimeNotification(...args),
  getUserSocketMap: (...args: Parameters<NotificationsService['getUserSocketMap']>) =>
    service().getUserSocketMap(...args),
  registerUserSocket: (...args: Parameters<NotificationsService['registerUserSocket']>) =>
    service().registerUserSocket(...args),
  unregisterUserSocket: (...args: Parameters<NotificationsService['unregisterUserSocket']>) =>
    service().unregisterUserSocket(...args),
  isUserOnline: (...args: Parameters<NotificationsService['isUserOnline']>) =>
    service().isUserOnline(...args),
  getNotifications: (...args: Parameters<NotificationsService['getNotifications']>) =>
    service().getNotifications(...args),
  markAsRead: (...args: Parameters<NotificationsService['markAsRead']>) =>
    service().markAsRead(...args),
  markAllAsRead: (...args: Parameters<NotificationsService['markAllAsRead']>) =>
    service().markAllAsRead(...args),
  getUnreadCount: (...args: Parameters<NotificationsService['getUnreadCount']>) =>
    service().getUnreadCount(...args),
  emitUnreadCount: (...args: Parameters<NotificationsService['emitUnreadCount']>) =>
    service().emitUnreadCount(...args),
  deleteNotification: (...args: Parameters<NotificationsService['deleteNotification']>) =>
    service().deleteNotification(...args),
};
