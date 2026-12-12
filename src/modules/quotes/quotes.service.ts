import { INotification } from '../../models/notification.model';
import { writeActivity, publishActivity } from '../notifications/activity.util';
import {
  Injectable,
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, isObjectIdOrHexString, Model } from 'mongoose';
import { SafetyService } from '../safety/safety.service';
import { QuoteViewerService } from './quote-viewer.service';

import { IQuote } from '../../models/quote.model';
import { IUser } from '../../models/user.model';
import { NotificationsService } from '../notifications/notifications.service';
import { NOTIFICATION_TYPES, REFERENCE_TYPES } from '../notifications/notification.constants';
import { buildQuoteCursorQuery, processPaginatedResults } from '../../shared/utils/cursor.util';
import { QuoteCacheService } from '../../infrastructure/cache/quote.cache';
import { CacheInvalidationService } from '../../infrastructure/cache/cache-invalidation.service';
import type { UpdateQuoteDto } from './quotes.dto';
import { rejectNearDuplicate, screenQuoteText } from './quote-integrity';

@Injectable()
export class QuotesService {
  constructor(
    @InjectModel('Quote') private quoteModel: Model<IQuote>,
    @InjectModel('User') private userModel: Model<IUser>,
    private notificationsService: NotificationsService,
    private readonly quoteCache: QuoteCacheService,
    private readonly cacheInvalidation: CacheInvalidationService,
    private readonly safety: SafetyService,
    private readonly viewer: QuoteViewerService
  ) {}

  async createQuote({
    text,
    author,
    category,
    hashtags = [],
    taggedUsers = [],
    creator,
    isRequote = false,
    parentQuoteId = null,
    isHiddenBySystem = false,
  }: {
    text: string;
    author?: string;
    category?: string;
    hashtags?: string[];
    taggedUsers?: string[];
    creator: string;
    isRequote?: boolean;
    parentQuoteId?: string;
    isHiddenBySystem?: boolean;
  }) {
    screenQuoteText(text);
    let events: INotification[] = [];
    const savedQuote = await this.quoteModel.db.transaction(async session => {
      events = [];
      await this.safety.lockActiveUser(creator, session);
      if (!isRequote) await this.checkRecentQuotes(text, creator, session);
      if (taggedUsers.length) {
        const blocked = new Set((await this.safety.blockedUserIds(creator, session)).map(String));
        if (taggedUsers.some(id => blocked.has(String(id).toLowerCase()))) {
          throw new ForbiddenException('Interaction blocked');
        }
      }
      if (isRequote) {
        if (!isObjectIdOrHexString(parentQuoteId)) {
          throw new BadRequestException('parentQuoteId is required for requote');
        }

        const parentQuote = await this.quoteModel
          .findOne({
            _id: parentQuoteId,
            isHiddenBySystem: { $ne: true },
            creator: { $nin: await this.safety.unavailableUserIds(creator, session) },
          })
          .session(session);

        if (!parentQuote) {
          throw new NotFoundException('Parent quote not found or hidden');
        }

        await this.safety.assertCanInteract(creator, parentQuote.creator?.toString(), session);

        const alreadyRequoted = await this.quoteModel
          .exists({
            creator,
            parentQuoteId,
          })
          .session(session);

        if (alreadyRequoted) {
          throw new BadRequestException('Already requoted');
        }
      }

      const [quote] = await this.quoteModel.create(
        [
          {
            text,
            author: author || 'Anonymous',
            category: category || '',
            hashtags: hashtags || [],
            taggedUsers,
            creator,
            isRequote,
            parentQuoteId,
            isHiddenBySystem,
          },
        ],
        { session }
      );

      await this.userModel.updateOne(
        { _id: creator },
        { $inc: { 'stats.quoteCount': 1 } },
        { session }
      );

      if (isRequote) {
        await this.quoteModel.updateOne(
          { _id: parentQuoteId },
          { $inc: { requotes: 1 } },
          { session }
        );
      }
      if (isRequote) {
        const parent = await this.quoteModel
          .findById(parentQuoteId)
          .select('creator')
          .session(session)
          .lean();
        if (parent?.creator) {
          const event = await writeActivity(this.quoteModel.db, session, {
            recipient: String(parent.creator),
            sender: creator,
            type: NOTIFICATION_TYPES.REQUOTE_QUOTE,
            message: 'Someone echoed your quote',
            referenceId: String(quote._id),
            referenceType: REFERENCE_TYPES.QUOTE,
            metadata: { originalQuoteId: parentQuoteId },
          });
          if (event) events.push(event);
        }
      }
      for (const recipient of new Set(taggedUsers.map(id => id.toLowerCase()))) {
        const event = await writeActivity(this.quoteModel.db, session, {
          recipient,
          sender: creator,
          type: NOTIFICATION_TYPES.MENTION_USER,
          message: 'Someone mentioned you in a quote',
          referenceId: String(quote._id),
          referenceType: REFERENCE_TYPES.QUOTE,
        });
        if (event) events.push(event);
      }
      return quote;
    });

    events.forEach(publishActivity);

    await this.quoteCache.warmUpQuoteCache(savedQuote);
    this.cacheInvalidation.emitQuoteCreated(savedQuote._id.toString(), creator);
    return this.serializeMutation(savedQuote, creator);
  }

  private async serializeMutation(quote: IQuote, viewerId: string) {
    const populated = await this.quoteModel.populate(quote.toObject(), {
      path: 'creator',
      select: 'username firstName lastName avatarUrl',
    });
    const [result] = await this.viewer.serialize([populated], viewerId);
    return result;
  }

  async getQuoteById(id: string, viewerId?: string) {
    if (!isObjectIdOrHexString(id)) throw new BadRequestException('Invalid quote ID');
    const blocked = await this.safety.unavailableUserIds(viewerId);
    const quote = await this.quoteModel
      .findOne({
        _id: id,
        isHiddenBySystem: { $ne: true },
        creator: { $nin: blocked },
      })
      .populate('creator', 'username firstName lastName avatarUrl')
      .lean();
    if (!quote) throw new NotFoundException('Quote not found');
    const [result] = await this.viewer.serialize([quote], viewerId);
    return result;
  }

  async getAllQuotes(viewerId?: string, cursor?: string, limit = 20) {
    const page = buildQuoteCursorQuery(cursor);
    const blocked = await this.safety.unavailableUserIds(viewerId);
    const visible = { isHiddenBySystem: { $ne: true }, creator: { $nin: blocked } };
    const [quotes, total] = await Promise.all([
      this.quoteModel
        .find({ ...visible, ...page })
        .sort({ createdAt: -1, _id: -1 })
        .limit(limit + 1)
        .populate('creator', 'username firstName lastName avatarUrl')
        .lean(),
      this.quoteModel.countDocuments(visible),
    ]);
    const { data, pagination } = processPaginatedResults(quotes, limit, ['createdAt', '_id']);
    return {
      quotes: await this.viewer.serialize(data, viewerId),
      pagination: { ...pagination, total },
    };
  }

  async updateQuote(
    id: string,
    creator: string,
    { text, author, category, hashtags }: UpdateQuoteDto
  ) {
    if (!isObjectIdOrHexString(id)) throw new BadRequestException('Invalid quote ID');
    const changes = Object.fromEntries(
      Object.entries({ text, author, category, hashtags }).filter(
        ([, value]) => value !== undefined
      )
    );
    const updatedQuote = await this.quoteModel.db.transaction(async session => {
      await this.safety.lockActiveUser(creator, session);
      const quote = await this.quoteModel.findById(id).session(session);
      if (!quote) throw new NotFoundException('Quote not found');
      if (String(quote.creator) !== creator) {
        throw new ForbiddenException('Cannot edit another user’s quote');
      }
      if (text !== undefined && text !== quote.text) {
        if (!quote.isRequote && [...text].length < 10) {
          const message = 'Quote text must be between 10 and 500 characters';
          throw new BadRequestException({ message, errors: [{ field: 'text', message }] });
        }
        screenQuoteText(text);
        if (!quote.isRequote) await this.checkRecentQuotes(text, creator, session, id);
      }
      if (!Object.keys(changes).length) return quote;
      return this.quoteModel.findOneAndUpdate(
        { _id: id, creator },
        { $set: changes },
        { new: true, runValidators: true, session }
      );
    });
    if (!updatedQuote) throw new NotFoundException('Quote not found');
    this.cacheInvalidation.emitQuoteUpdated(id);
    await this.quoteCache.warmUpQuoteCache(updatedQuote);
    return this.serializeMutation(updatedQuote, creator);
  }

  private async checkRecentQuotes(
    text: string,
    creator: string,
    session: ClientSession,
    editedId?: string
  ) {
    // shortcut: compare with the 100 most recent originals, add indexed similarity if the policy expands.
    const recent = await this.quoteModel
      .find({
        creator,
        isRequote: { $ne: true },
        ...(editedId && { _id: { $ne: editedId } }),
      })
      .sort({ createdAt: -1, _id: -1 })
      .limit(100)
      .select('text')
      .session(session)
      .lean();
    rejectNearDuplicate(
      text,
      recent.map(quote => quote.text ?? '')
    );
  }

  async deleteQuote(id: string, creator: string) {
    if (!isObjectIdOrHexString(id)) throw new BadRequestException('Invalid quote ID');
    const quote = await this.quoteModel.findById(id);
    if (!quote) throw new NotFoundException('Quote not found');
    if (quote.creator?.toString() !== creator)
      throw new ForbiddenException('Cannot delete another user’s quote');

    const hiddenIds = await this.quoteModel.db.transaction(async session => {
      await this.safety.lockActiveUser(creator, session);
      let parentIds = [quote._id];
      const descendantIds = [];
      const db = this.quoteModel.db;
      while (parentIds.length) {
        const children = await this.quoteModel
          .find({ parentQuoteId: { $in: parentIds } })
          .select('_id')
          .session(session)
          .lean();
        parentIds = children.map(child => child._id);
        descendantIds.push(...parentIds);
      }
      if (descendantIds.length) {
        await this.quoteModel.updateMany(
          { _id: { $in: descendantIds } },
          { $set: { isHiddenBySystem: true } },
          { session }
        );
      }
      const result = await this.quoteModel.deleteOne({ _id: quote._id, creator }, { session });
      if (!result.deletedCount) throw new NotFoundException('Quote not found');
      const comments = db.model('Comment');
      const commentIds = await comments.distinct('_id', { quote: quote._id }).session(session);
      await comments.deleteMany({ quote: quote._id }, { session });
      await db.model('Reaction').deleteMany({ quote: quote._id }, { session });
      await db.model('ReactionToggle').deleteMany({ quote: quote._id }, { session });
      await db.model('CollectionItem').deleteMany({ quoteId: quote._id }, { session });
      await db
        .model('UserContentPreference')
        .deleteMany({ type: 'QUOTE', targetId: String(quote._id) }, { session });
      await db
        .model('Report')
        .deleteMany({ targetId: quote._id, targetType: 'QUOTE' }, { session });
      await db
        .model('ReportStats')
        .deleteMany({ targetId: quote._id, targetType: 'QUOTE' }, { session });
      await db.model('Notification').deleteMany(
        {
          $or: [
            { referenceId: { $in: [quote._id, ...descendantIds, ...commentIds] } },
            { 'metadata.quoteId': String(quote._id) },
            { 'metadata.originalQuoteId': String(quote._id) },
          ],
        },
        { session }
      );
      if (quote.parentQuoteId)
        await this.quoteModel.updateOne(
          { _id: quote.parentQuoteId, requotes: { $gt: 0 } },
          { $inc: { requotes: -1 } },
          { session }
        );
      await this.userModel.updateOne(
        { _id: creator, 'stats.quoteCount': { $gt: 0 } },
        { $inc: { 'stats.quoteCount': -1 } },
        { session }
      );
      return descendantIds;
    });
    for (const hiddenId of hiddenIds) this.cacheInvalidation.emitQuoteUpdated(String(hiddenId));
    if (quote.parentQuoteId) this.cacheInvalidation.emitQuoteUpdated(String(quote.parentQuoteId));
    if (quote) {
      // Invalidate quote cache
      this.cacheInvalidation.emitQuoteDeleted(id, quote.creator?.toString() || '');
      return quote;
    }
    return null;
  }

  async getQuotesByUser({
    userId,
    cursor = null,
    limit = 20,
  }: {
    userId: string;
    cursor?: string | null;
    limit?: number;
  }) {
    const query = { creator: userId, ...buildQuoteCursorQuery(cursor) };

    const [quotes, total] = await Promise.all([
      this.quoteModel
        .find(query)
        .sort({ createdAt: -1, _id: -1 })
        .limit(limit + 1)
        .populate('creator', 'username firstName lastName avatarUrl')
        .lean(),
      this.quoteModel.countDocuments({ creator: userId }),
    ]);

    const { data, pagination } = processPaginatedResults(quotes, limit, ['createdAt', '_id']);

    return {
      quotes: await this.viewer.serialize(data, userId),
      pagination: { ...pagination, total },
    };
  }

  async likeQuote(quoteId: string, _userId: string) {
    const quote = await this.quoteModel.findById(quoteId);
    if (!quote) {
      return null;
    }
    await this.quoteModel.findByIdAndUpdate(quoteId, { $inc: { likes: 1 } });
    const updatedQuote = await this.quoteModel.findById(quoteId);
    return { likeCount: updatedQuote?.likes || 0 };
  }
}
