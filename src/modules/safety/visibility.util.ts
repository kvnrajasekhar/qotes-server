import { ClientSession, Connection } from 'mongoose';
import User, { IUser } from '../../models/user.model';
import Block, { IUserBlock } from '../../models/block.model';

export async function unavailableUserIds(
  db: Connection,
  viewerId?: string | null,
  session?: ClientSession
) {
  const banned = await db
    .model<IUser>(User.modelName)
    .find({ isBanned: true })
    .select('_id')
    .session(session ?? null)
    .lean();
  const blocks = viewerId
    ? await db
        .model<IUserBlock>(Block.modelName)
        .find({ $or: [{ blocker: viewerId }, { blocked: viewerId }] })
        .session(session ?? null)
        .lean()
    : [];
  const ids = [
    ...banned.map(user => user._id),
    ...blocks.map(block => (String(block.blocker) === viewerId ? block.blocked : block.blocker)),
  ];
  return [...new Map(ids.map(id => [String(id), id])).values()];
}
