import { deletionVisible } from '../quotes/deletion-visibility';
import { VISIBLE_QUOTE } from '../quotes/quote-visibility';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types, isObjectIdOrHexString } from 'mongoose';
import { createHash } from 'crypto';
import { IComment } from '../../models/comment.model';
import { IQuote } from '../../models/quote.model';
import { INotification } from '../../models/notification.model';
import { SafetyService } from '../safety/safety.service';
import { NotificationsService } from '../notifications/notifications.service';
import { NOTIFICATION_TYPES, REFERENCE_TYPES } from '../notifications/notification.constants';
import {
  buildQuoteCursorQuery,
  decodeCursor,
  encodeCursor,
  processPaginatedResults,
} from '../../shared/utils/cursor.util';
import { CursorPageDto } from '../../shared/validation/cursor-page.dto';
import { CreateCommentDto } from './comments.dto';
import { CacheInvalidationService } from '../../infrastructure/cache/cache-invalidation.service';
import { IUser } from '../../models/user.model';

const AUTHOR_FIELDS = 'username firstName lastName avatarUrl';

export function commentId(id: string) {
  if (!isObjectIdOrHexString(id)) throw new BadRequestException('Invalid comment or quote ID');
  return id.toLowerCase();
}

@Injectable()
export class CommentsService {
  constructor(
    @InjectModel('Comment') private readonly comments: Model<IComment>,
    @InjectModel('Quote') private readonly quotes: Model<IQuote>,
    @InjectModel('User') private readonly users: Model<IUser>,
    @InjectModel('Notification') private readonly notifications: Model<INotification>,
    private readonly safety: SafetyService,
    private readonly delivery: NotificationsService,
    private readonly cache: CacheInvalidationService
  ) {}

  private async visibleQuote(id: string, viewerId?: string, session?: ClientSession) {
    commentId(id);
    const quote = await this.quotes
      .findOne({ _id: id, ...VISIBLE_QUOTE })
      .session(session ?? null)
      .lean();
    if (!quote) throw new NotFoundException('Quote not found');
    await this.safety.assertQuoteAvailable(id, session);
    if (quote.creator) {
      const author = await this.users
        .exists({ _id: quote.creator, isBanned: { $ne: true } })
        .session(session ?? null);
      if (!author) throw new NotFoundException('Quote not found');
      if (viewerId) await this.safety.assertCanInteract(viewerId, String(quote.creator), session);
    }
    return quote;
  }

  private async visibleComment(id: string, viewerId?: string, session?: ClientSession) {
    commentId(id);
    const comment = await this.comments
      .findById(id)
      .session(session ?? null)
      .lean();
    if (!comment) throw new NotFoundException('Comment not found');
    await this.visibleQuote(String(comment.quote), viewerId, session);
    if (comment.isDeleted && !comment.author) return comment;
    if (
      !(await this.users
        .exists({ _id: comment.author, isBanned: { $ne: true } })
        .session(session ?? null))
    ) {
      throw new NotFoundException('Comment not found');
    }
    if (viewerId) await this.safety.assertCanInteract(viewerId, String(comment.author), session);
    return comment;
  }

  async list(
    quoteId: string,
    { cursor, limit = 20 }: CursorPageDto,
    viewerId?: string,
    parentComment: string | null = null
  ) {
    await this.visibleQuote(quoteId, viewerId);
    const blocked = viewerId ? await this.safety.blockedUserIds(viewerId) : [];
    const pageQuery = buildQuoteCursorQuery(cursor);
    if (cursor) {
      const { createdAt, _id } = decodeCursor(cursor);
      if (!isObjectIdOrHexString(_id)) throw new BadRequestException('Invalid comment cursor');
      pageQuery.$or = [
        { createdAt: { $lt: new Date(String(createdAt)) } },
        { createdAt: new Date(String(createdAt)), _id: { $lt: new Types.ObjectId(String(_id)) } },
      ];
    }
    const rows = await this.comments
      .aggregate([
        {
          $match: {
            quote: new Types.ObjectId(quoteId),
            parentComment: parentComment ? new Types.ObjectId(parentComment) : null,
            author: { $nin: blocked },
            ...(parentComment && { isDeleted: { $ne: true } }),
            ...pageQuery,
          },
        },
        {
          $lookup: {
            from: this.users.collection.name,
            localField: 'author',
            foreignField: '_id',
            as: 'account',
          },
        },
        { $unwind: { path: '$account', preserveNullAndEmptyArrays: true } },
        {
          $match: {
            $or: [
              { 'account._id': { $exists: true }, 'account.isBanned': { $ne: true } },
              { isDeleted: true, author: null },
            ],
          },
        },
        { $sort: { createdAt: -1, _id: -1 } },
        { $limit: limit + 1 },
        {
          $project: {
            _id: 1,
            quote: 1,
            text: 1,
            parentComment: 1,
            repliesCount: 1,
            createdAt: 1,
            updatedAt: 1,
            isEdited: 1,
            isDeleted: 1,
            author: {
              _id: '$account._id',
              username: '$account.username',
              firstName: '$account.firstName',
              lastName: '$account.lastName',
              avatarUrl: '$account.avatarUrl',
            },
          },
        },
      ])
      .option({ maxTimeMS: 5000 });
    const { data, pagination } = processPaginatedResults(rows, limit, ['createdAt', '_id']);
    return {
      comments: data.map(row => ({
        ...row,
        author: row.author?._id ? row.author : null,
        text: row.isDeleted ? null : row.text,
      })),
      pagination,
    };
  }

  /** Profile replies include root comments and replies, with the same visibility as quote detail. */
  async byUser(userId: string, { cursor, limit = 20 }: CursorPageDto, viewerId?: string) {
    if (!isObjectIdOrHexString(userId)) throw new BadRequestException('Invalid user ID');
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      throw new BadRequestException('Invalid reply page size');
    const author = await this.users
      .findOne({
        _id: userId,
        isBanned: { $ne: true },
        deletionRequestedAt: { $exists: false },
      })
      .select(AUTHOR_FIELDS)
      .lean();
    if (!author) throw new NotFoundException('User not found');
    if (viewerId) await this.safety.assertCanInteract(viewerId, userId);
    const excluded = await this.safety.unavailableUserIds(viewerId);
    type ReplyRow = Pick<
      IComment,
      | '_id'
      | 'quote'
      | 'text'
      | 'parentComment'
      | 'repliesCount'
      | 'createdAt'
      | 'isEdited'
      | 'isDeleted'
    > & { targetQuote: IQuote };
    const visible: ReplyRow[] = [];
    let next = cursor;
    while (visible.length <= limit) {
      const after = buildQuoteCursorQuery(next);
      if (next) {
        const decoded = decodeCursor(next);
        if (!isObjectIdOrHexString(decoded._id))
          throw new BadRequestException('Invalid reply cursor');
        after.$or = [
          { createdAt: { $lt: new Date(String(decoded.createdAt)) } },
          {
            createdAt: new Date(String(decoded.createdAt)),
            _id: { $lt: new Types.ObjectId(String(decoded._id)) },
          },
        ];
      }
      const rows = await this.comments
        .aggregate<ReplyRow>([
          { $match: { author: new Types.ObjectId(userId), isDeleted: { $ne: true }, ...after } },
          { $sort: { createdAt: -1, _id: -1 } },
          {
            $lookup: {
              from: this.quotes.collection.name,
              localField: 'quote',
              foreignField: '_id',
              as: 'targetQuote',
            },
          },
          { $unwind: '$targetQuote' },
          {
            $match: {
              'targetQuote.deletionRequestedAt': { $exists: false },
              'targetQuote.isHiddenBySystem': { $ne: true },
              'targetQuote.isHiddenByModerator': { $ne: true },
              'targetQuote.creator': { $nin: excluded },
            },
          },
          {
            $lookup: {
              from: this.users.collection.name,
              localField: 'targetQuote.creator',
              foreignField: '_id',
              as: 'quoteOwner',
            },
          },
          {
            $match: {
              'quoteOwner.0': { $exists: true },
              'quoteOwner.deletionRequestedAt': { $exists: false },
            },
          },
          { $limit: limit + 1 },
          {
            $project: {
              _id: 1,
              quote: 1,
              text: 1,
              parentComment: 1,
              repliesCount: 1,
              createdAt: 1,
              isEdited: 1,
              isDeleted: 1,
              targetQuote: 1,
            },
          },
        ])
        .option({ maxTimeMS: 5000 });
      const allowed = new Set(
        (
          await deletionVisible(
            this.quotes.db,
            rows.map(row => row.targetQuote)
          )
        ).map(row => String(row._id))
      );
      visible.push(...rows.filter(row => allowed.has(String(row.quote))));
      if (rows.length <= limit) break;
      const last = rows[rows.length - 1];
      next = encodeCursor({ createdAt: last.createdAt, _id: String(last._id) });
    }
    const { data, pagination } = processPaginatedResults(visible, limit, ['createdAt', '_id']);
    return {
      comments: data.map(({ targetQuote: _quote, ...row }) => ({
        ...row,
        author: {
          _id: author._id,
          username: author.username,
          firstName: author.firstName,
          lastName: author.lastName,
          avatarUrl: author.avatarUrl,
        },
      })),
      pagination,
    };
  }

  async replies(id: string, page: CursorPageDto, viewerId?: string) {
    const parent = await this.visibleComment(id, viewerId);
    if (parent.parentComment) throw new BadRequestException('Replies have one level');
    return this.list(String(parent.quote), page, viewerId, id);
  }

  async create(quoteId: string, userId: string, body: CreateCommentDto, key: string) {
    quoteId = commentId(quoteId);
    if (typeof key !== 'string' || !/^[\x21-\x7e]{1,128}$/.test(key)) {
      throw new BadRequestException(
        'Idempotency-Key must contain 1–128 printable non-space ASCII characters'
      );
    }
    const parentId = body.parentCommentId ? commentId(body.parentCommentId) : null;
    const hash = createHash('sha256')
      .update(JSON.stringify([quoteId, parentId, body.text]))
      .digest('hex');
    const replay = async (session?: ClientSession) => {
      const existing = await this.comments
        .findOne({ author: userId, requestKey: key })
        .select('+requestHash +requestResponse')
        .session(session ?? null)
        .lean();
      if (!existing) return null;
      if (existing.isDeleted) throw new ConflictException('Comment was removed');
      if (existing.requestHash !== hash)
        throw new ConflictException('Idempotency-Key was reused with a different comment');
      return existing.requestResponse;
    };
    let event: INotification | undefined;
    let response: unknown;
    try {
      response = await this.comments.db.transaction(async session => {
        event = undefined;
        await this.safety.lockActiveUser(userId, session);
        const quote = await this.visibleQuote(quoteId, userId, session);
        const existing = await replay(session);
        if (existing) return existing;
        let recipient = quote.creator?.toString();
        if (parentId) {
          const parent = await this.visibleComment(parentId, userId, session);
          if (String(parent.quote) !== quoteId || parent.parentComment)
            throw new BadRequestException('Parent must be a root comment on this quote');
          const updated = await this.comments.updateOne(
            { _id: parentId, isDeleted: { $ne: true } },
            { $inc: { repliesCount: 1 } },
            { session }
          );
          if (!updated.matchedCount) throw new NotFoundException('Parent comment was deleted');
          recipient = String(parent.author);
        }
        const [comment] = await this.comments.create(
          [
            {
              quote: quoteId,
              author: userId,
              text: body.text,
              parentComment: parentId,
              requestKey: key,
              requestHash: hash,
            },
          ],
          { session }
        );
        const count = await this.quotes.updateOne(
          { _id: quoteId, ...VISIBLE_QUOTE },
          { $inc: { commentsCount: 1 } },
          { session }
        );
        if (!count.matchedCount) throw new NotFoundException('Quote not found');
        const result = await this.comments
          .findById(comment._id)
          .select('_id quote author text parentComment repliesCount createdAt isEdited isDeleted')
          .session(session)
          .populate('author', AUTHOR_FIELDS)
          .lean();
        await this.comments.updateOne(
          { _id: comment._id },
          { $set: { requestResponse: result } },
          { session }
        );
        if (recipient && recipient !== userId && process.env.NOTIFICATIONS_ENABLED === 'true') {
          [event] = await this.notifications.create(
            [
              {
                recipient,
                sender: userId,
                type: parentId
                  ? NOTIFICATION_TYPES.REPLY_COMMENT
                  : NOTIFICATION_TYPES.COMMENT_QUOTE,
                message: parentId
                  ? 'Someone replied to your comment'
                  : 'Someone commented on your quote',
                referenceId: comment._id,
                referenceType: REFERENCE_TYPES.COMMENT,
                metadata: { quoteId, parentCommentId: parentId },
              },
            ],
            { session }
          );
        }
        return result;
      });
    } catch (error) {
      if (error?.code !== 11000) throw error;
      response = await replay();
      if (!response)
        throw new ConflictException('Comment request is in progress; retry with the same key');
    }
    this.cache.emitQuoteUpdated(quoteId);
    if (event) await this.delivery.sendRealtimeNotification(String(event.recipient), event);
    return response;
  }

  async edit(id: string, userId: string, text: string) {
    return this.comments.db.transaction(async session => {
      await this.safety.lockActiveUser(userId, session);
      const comment = await this.visibleComment(id, userId, session);
      if (String(comment.author) !== userId)
        throw new ForbiddenException('Cannot edit another user’s comment');
      const result = await this.comments
        .findOneAndUpdate(
          { _id: id, isDeleted: { $ne: true } },
          { $set: { text, isEdited: true, updatedAt: new Date() } },
          { session, new: true, runValidators: true }
        )
        .select(
          '_id quote author text parentComment repliesCount createdAt updatedAt isEdited isDeleted'
        )
        .populate('author', AUTHOR_FIELDS)
        .lean();
      if (!result) throw new NotFoundException('Comment was deleted');
      return result;
    });
  }

  async remove(id: string, userId: string) {
    const quoteId = await this.comments.db.transaction(async session => {
      await this.safety.lockActiveUser(userId, session);
      const comment = await this.visibleComment(id, userId, session);
      if (String(comment.author) !== userId)
        throw new ForbiddenException('Cannot delete another user’s comment');
      return this.removeStoredComment(comment, session);
    });
    this.cache.emitQuoteUpdated(quoteId);
  }
  async removeForModeration(id: string, session: ClientSession) {
    commentId(id);
    const comment = await this.comments.findById(id).session(session).lean();
    if (!comment) throw new NotFoundException('Comment not found');
    return this.removeStoredComment(comment, session);
  }

  private async removeStoredComment(
    comment: Pick<IComment, '_id' | 'quote' | 'parentComment'>,
    session: ClientSession
  ) {
    const id = String(comment._id);
    const removed = await this.comments.updateOne(
      { _id: id, isDeleted: { $ne: true } },
      { $set: { text: '', isDeleted: true, deletedAt: new Date() } },
      { session }
    );
    if (!removed.modifiedCount) return String(comment.quote);
    await this.quotes.updateOne(
      { _id: comment.quote, commentsCount: { $gt: 0 } },
      { $inc: { commentsCount: -1 } },
      { session }
    );
    if (comment.parentComment)
      await this.comments.updateOne(
        { _id: comment.parentComment, repliesCount: { $gt: 0 } },
        { $inc: { repliesCount: -1 } },
        { session }
      );
    await this.notifications.updateMany(
      { referenceId: comment._id, referenceType: REFERENCE_TYPES.COMMENT },
      { $set: { isDeleted: true } },
      { session }
    );
    return String(comment.quote);
  }
}
