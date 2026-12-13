import { ClientSession, Connection } from 'mongoose';
import { INotification } from '../../models/notification.model';
import notificationService from './notification.service';

export async function writeActivity(
  db: Connection,
  session: ClientSession,
  data: {
    recipient: string;
    sender: string;
    type: string;
    message: string;
    referenceId: string;
    referenceType: string;
    metadata?: Record<string, unknown>;
  }
) {
  if (
    process.env.NOTIFICATIONS_ENABLED !== 'true' ||
    data.recipient.toLowerCase() === data.sender.toLowerCase()
  )
    return;
  // Lock the recipient against concurrent account deletion and block changes.
  const recipient = await db
    .model('User')
    .updateOne(
      { _id: data.recipient, isBanned: { $ne: true } },
      { $currentDate: { updatedAt: true } },
      { session, timestamps: false }
    );
  if (!recipient.matchedCount) return;
  const [event] = await db.model<INotification>('Notification').create([data], { session });
  return event;
}
export function publishActivity(event?: INotification) {
  if (event) void notificationService.sendRealtimeNotification(String(event.recipient), event);
}
