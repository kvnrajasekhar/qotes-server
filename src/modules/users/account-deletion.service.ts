import { hideDependentEchoes } from '../quotes/echo-deletion.util';
import { Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { IUser } from '../../models/user.model';
import { IQuote } from '../../models/quote.model';
import { IFollow } from '../../models/follow.model';
import { ICollectionItem } from '../../models/collectionItem.model';
import { IReaction, REACTION_TYPES } from '../../models/reaction.model';
import { CacheInvalidationService } from '../../infrastructure/cache/cache-invalidation.service';
import { CloudinaryService } from '../../infrastructure/media/cloudinary.service';
import { getIO } from '../notifications/notification.socket';

@Injectable()
export class AccountDeletionService {
  private readonly logger = new Logger(AccountDeletionService.name);

  constructor(
    @InjectModel('User') private readonly users: Model<IUser>,
    @Inject('CLOUDINARY_SERVICE') private readonly media: CloudinaryService,
    private readonly cache: CacheInvalidationService
  ) {}

  async delete(userId: string) {
    const db = this.users.db;
    const quotes = db.model<IQuote>('Quote');
    const follows = db.model<IFollow>('Follow');
    const items = db.model<ICollectionItem>('CollectionItem');
    const reactions = db.model<IReaction>('Reaction');
    const collections = db.model('Collection');
    const comments = db.model('Comment');
    const id = new Types.ObjectId(userId);

    const removed = await db.transaction(async session => {
      const user = await this.users
        .findOneAndDelete({ _id: id }, { session })
        .select('avatarUrl')
        .lean();
      if (!user) throw new NotFoundException('User not found');

      const affectedFollows = { $or: [{ follower: id }, { following: id }] };
      const edges = await follows
        .find(affectedFollows)
        .select('follower following')
        .session(session)
        .lean();
      if (edges.length) {
        await this.users.bulkWrite(
          edges.map(edge => {
            const outgoing = String(edge.follower) === userId;
            const peer = outgoing ? edge.following : edge.follower;
            const counter = outgoing ? 'stats.followerCount' : 'stats.followingCount';
            return {
              updateOne: {
                filter: { _id: peer, [counter]: { $gt: 0 } },
                update: { $inc: { [counter]: -1 } },
              },
            };
          }),
          { session }
        );
        await follows.deleteMany(affectedFollows, { session });
      }

      const authored = await quotes
        .find({ creator: id })
        .select('parentQuoteId')
        .session(session)
        .lean();
      const quoteIds = authored.map(quote => quote._id);
      const collectionIds = await collections.distinct('_id', { owner: id }).session(session);
      const deletedComments = await comments
        .find({ $or: [{ author: id }, { quote: { $in: quoteIds } }] })
        .select('_id quote parentComment isDeleted')
        .session(session)
        .lean();
      const commentIds = deletedComments.map(comment => comment._id);
      const survivingQuoteComments = deletedComments.filter(
        comment =>
          !comment.isDeleted && !quoteIds.some(quoteId => String(quoteId) === String(comment.quote))
      );
      for (const comment of survivingQuoteComments) {
        await quotes.updateOne(
          { _id: comment.quote, commentsCount: { $gt: 0 } },
          { $inc: { commentsCount: -1 } },
          { session }
        );
        if (comment.parentComment) {
          await comments.updateOne(
            { _id: comment.parentComment, repliesCount: { $gt: 0 } },
            { $inc: { repliesCount: -1 } },
            { session }
          );
        }
      }
      const personalItems = await items
        .find({ collectionId: { $in: collectionIds }, quoteId: { $nin: quoteIds } })
        .select('quoteId')
        .session(session)
        .lean();
      const personalReactions = await reactions
        .find({ user: id, quote: { $nin: quoteIds } })
        .select('quote type')
        .session(session)
        .lean();

      const decrements = [
        ...authored
          .filter(quote => quote.parentQuoteId)
          .map(quote => ({ id: quote.parentQuoteId, field: 'requotes' })),
        ...personalItems.map(item => ({ id: item.quoteId, field: 'saves' })),
        ...personalReactions
          .filter(row => REACTION_TYPES.includes(row.type))
          .map(row => ({ id: row.quote, field: 'reactions.' + row.type })),
      ];
      if (decrements.length) {
        await quotes.bulkWrite(
          decrements.map(({ id: quoteId, field }) => ({
            updateOne: {
              filter: { _id: quoteId, [field]: { $gt: 0 } },
              update: { $inc: { [field]: -1 } },
            },
          })),
          { session }
        );
      }
      const hiddenEchoIds = await hideDependentEchoes(quotes, quoteIds, session);
      await quotes.deleteMany({ creator: id }, { session });
      await items.deleteMany(
        { $or: [{ collectionId: { $in: collectionIds } }, { quoteId: { $in: quoteIds } }] },
        { session }
      );
      await collections.deleteMany({ owner: id }, { session });
      await reactions.deleteMany(
        { $or: [{ user: id }, { quote: { $in: quoteIds } }] },
        { session }
      );

      await comments.deleteMany({ _id: { $in: commentIds } }, { session });
      await comments.updateMany(
        { parentComment: { $in: commentIds } },
        { $set: { parentComment: null } },
        { session }
      );
      await comments.updateMany({ likes: id }, { $pull: { likes: id } }, { session });

      const contentIds = [id, ...quoteIds, ...commentIds];
      const affectedQuoteIds = [...quoteIds, ...hiddenEchoIds];
      const echoCommentIds = await comments
        .distinct('_id', { quote: { $in: hiddenEchoIds } })
        .session(session);
      await db.model('Notification').deleteMany(
        {
          $or: [
            { recipient: id },
            { sender: id },
            { referenceId: { $in: [...contentIds, ...hiddenEchoIds, ...echoCommentIds] } },
            { 'metadata.originalQuoteId': { $in: affectedQuoteIds.map(String) } },
            { 'metadata.quoteId': { $in: affectedQuoteIds.map(String) } },
          ],
        },
        { session }
      );
      await db.model('Block').deleteMany({ $or: [{ blocker: id }, { blocked: id }] }, { session });
      await db.model('UserContentPreference').deleteMany(
        {
          $or: [
            { userId: id },
            { type: 'AUTHOR', targetId: userId },
            { type: 'QUOTE', targetId: { $in: quoteIds.map(String) } },
          ],
        },
        { session }
      );
      const personalReports = await db
        .model('Report')
        .find({ reporterId: id, targetId: { $nin: contentIds } })
        .select('targetId')
        .session(session)
        .lean();
      for (const report of personalReports)
        await db
          .model('ReportStats')
          .updateOne(
            { targetId: report.targetId, totalReports: { $gt: 0 } },
            { $inc: { totalReports: -1 } },
            { session }
          );
      // A moderation decision survives reporter deletion; only the count changes.
      await db
        .model('ReactionToggle')
        .deleteMany({ $or: [{ user: id }, { quote: { $in: quoteIds } }] }, { session });
      await db
        .model('Report')
        .deleteMany({ $or: [{ reporterId: id }, { targetId: { $in: contentIds } }] }, { session });
      await db.model('ReportStats').deleteMany({ targetId: { $in: contentIds } }, { session });
      await db.model('Token').deleteMany({ userId: id }, { session });

      return {
        user,
        quoteIds,
        hiddenEchoIds,
        collectionIds,
        edges,
        decrements,
        survivingQuoteComments,
      };
    });

    this.cache.emitUserDeleted(userId);
    for (const id of removed.hiddenEchoIds) this.cache.emitQuoteUpdated(String(id));
    for (const comment of removed.survivingQuoteComments)
      this.cache.emitQuoteUpdated(String(comment.quote));
    for (const quoteId of removed.quoteIds) this.cache.emitQuoteDeleted(String(quoteId), userId);
    for (const collectionId of removed.collectionIds)
      this.cache.emitCollectionDeleted(String(collectionId), userId);
    for (const quoteId of new Set(removed.decrements.map(entry => String(entry.id))))
      this.cache.emitQuoteUpdated(quoteId);
    for (const edge of removed.edges)
      this.cache.emitFollowToggled(String(edge.follower), String(edge.following));
    getIO()
      ?.in('user:' + userId)
      .disconnectSockets(true);

    const avatarUrl = removed.user.avatarUrl;
    const avatarId =
      avatarUrl &&
      (this.media.getPublicIdFromUrl(avatarUrl) ??
        this.media.getPublicIdFromUrl(avatarUrl, 'quotes-app/avatars'));
    if (avatarId) {
      try {
        await this.media.deleteImage(avatarId);
      } catch (error) {
        this.logger.warn('Failed to remove avatar for deleted account', error);
      }
    }
  }
}
