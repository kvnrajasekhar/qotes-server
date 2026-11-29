import {
  Injectable,
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isObjectIdOrHexString, Model } from 'mongoose';
import { SafetyService } from '../safety/safety.service';
import { QuoteViewerService } from './quote-viewer.service';

import { IQuote } from '../../models/quote.model';
import { IUser } from '../../models/user.model';
import { NotificationsService } from '../notifications/notifications.service';
import { NOTIFICATION_TYPES, REFERENCE_TYPES } from '../notifications/notification.constants';
import { buildCursorQuery, processPaginatedResults } from '../../shared/utils/cursor.util';
import { QuoteCacheService } from '../../infrastructure/cache/quote.cache';
import { CacheInvalidationService } from '../../infrastructure/cache/cache-invalidation.service';

const NOTIFICATIONS_ENABLED = process.env.NOTIFICATIONS_ENABLED === 'true';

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
    const savedQuote = await this.quoteModel.db.transaction(async session => {
      await this.safety.lockActiveUser(creator, session);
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
      return quote;
    });

    if (isRequote && NOTIFICATIONS_ENABLED) {
      void process.nextTick(async () => {
        try {
          const parentQuote = await this.quoteModel
            .findById(parentQuoteId)
            .select('creator text author')
            .lean();
          const requoter = await this.userModel.findById(creator).lean();

          if (parentQuote?.creator && requoter && parentQuote.creator.toString() !== creator) {
            await this.notificationsService.createNotification({
              recipient: parentQuote.creator.toString(),
              sender: creator,
              type: NOTIFICATION_TYPES.REQUOTE_QUOTE,
              message: `${requoter.username || 'Someone'} requoted your quote`,
              referenceId: savedQuote._id.toString(),
              referenceType: REFERENCE_TYPES.QUOTE,
              metadata: {
                originalQuoteId: parentQuoteId,
                originalQuoteText: parentQuote.text,
                originalQuoteAuthor: parentQuote.author,
                senderName: requoter.username,
              },
            });
          }
        } catch (error) {
          console.error('Failed to create requote notification:', error);
        }
      });
    }

    await this.quoteCache.warmUpQuoteCache(savedQuote);
    this.cacheInvalidation.emitQuoteCreated(savedQuote._id.toString(), creator);
    return savedQuote;
  }

  async getQuoteById(id: string, viewerId: string) {
    if (!isObjectIdOrHexString(id)) throw new BadRequestException('Invalid quote ID');
    const blocked = await this.safety.blockedUserIds(viewerId);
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

  async getAllQuotes(viewerId: string) {
    const blocked = await this.safety.blockedUserIds(viewerId);
    const quotes = await this.quoteModel
      .find({
        isHiddenBySystem: { $ne: true },
        creator: { $nin: blocked },
      })
      .lean();
    return this.viewer.serialize(quotes, viewerId);
  }

  async updateQuote(id: string, creator: string, updateData: Partial<Record<string, unknown>>) {
    const editable = ['text', 'author', 'category', 'hashtags'];
    const changes = Object.fromEntries(
      Object.entries(updateData ?? {}).filter(([key]) => editable.includes(key))
    );
    const updatedQuote = await this.quoteModel.findOneAndUpdate(
      { _id: id, creator },
      { $set: changes },
      { new: true, runValidators: true }
    );
    if (updatedQuote) {
      // Invalidate quote cache
      this.cacheInvalidation.emitQuoteUpdated(id);
      // Warm up cache with updated quote
      await this.quoteCache.warmUpQuoteCache(updatedQuote);
    }
    return updatedQuote;
  }

  async deleteQuote(id: string, creator: string) {
    if (!isObjectIdOrHexString(id)) throw new BadRequestException('Invalid quote ID');
    const quote = await this.quoteModel.findById(id);
    if (!quote) throw new NotFoundException('Quote not found');
    if (quote.creator?.toString() !== creator)
      throw new ForbiddenException('Cannot delete another user’s quote');

    await this.quoteModel.db.transaction(async session => {
      let parentIds = [quote._id];
      const descendantIds = [];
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
      await this.userModel.updateOne(
        { _id: creator, 'stats.quoteCount': { $gt: 0 } },
        { $inc: { 'stats.quoteCount': -1 } },
        { session }
      );
    });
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
    const query = { creator: userId };

    if (cursor) {
      Object.assign(query, buildCursorQuery(cursor, 'createdAt', -1));
    }

    const quotes = await this.quoteModel
      .find(query)
      .sort({ createdAt: -1 })
      .limit(limit + 1)
      .lean();

    const { data, pagination } = processPaginatedResults(quotes, limit, ['createdAt']);

    return {
      quotes: await this.viewer.serialize(data, userId),
      pagination: { cursor: pagination.cursor, hasMore: pagination.hasMore },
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
