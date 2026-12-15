import { VISIBLE_QUOTE } from '../quotes/quote-visibility';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { FilterQuery, isObjectIdOrHexString, Model, Types } from 'mongoose';

import type { IQuote } from '../../models/quote.model';
import type { IFollow } from '../../models/follow.model';
import type { IUser } from '../../models/user.model';
import { SafetyService } from '../safety/safety.service';
import { QuoteViewerService } from '../quotes/quote-viewer.service';
import type { IUserContentPreference } from '../../models/userContentPreference.model';
import { buildQuoteCursorQuery, processPaginatedResults } from '../../shared/utils/cursor.util';

function exactLabels(values: string[], optionalHash = false) {
  const names = values.map(value => (optionalHash ? value.trim().replace(/^#/, '') : value.trim()));
  return [...new Set(names.filter(Boolean))].map(name => {
    const literal = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`^${optionalHash ? '#?' : ''}${literal}$`, 'i');
  });
}

function applyCategory(query: FilterQuery<IQuote>, category?: string) {
  const name = category?.trim();
  if (name && name.toLowerCase() !== 'all') {
    query.category = { ...query.category, $in: exactLabels([name]) };
  }
}

@Injectable()
export class FeedsService {
  constructor(
    @InjectModel('Quote') private readonly quoteModel: Model<IQuote>,
    @InjectModel('Follow') private readonly followModel: Model<IFollow>,
    private readonly safety: SafetyService,
    private readonly viewer: QuoteViewerService,
    @InjectModel('User') private readonly users: Model<IUser>,
    @InjectModel('UserContentPreference')
    private readonly preferenceModel: Model<IUserContentPreference>
  ) {}

  async getGlobalFeed({
    userId,
    cursor = null,
    limit = 10,
    category,
  }: {
    userId?: string;
    cursor?: string | null;
    limit?: number;
    category?: string;
  }) {
    const page = buildQuoteCursorQuery(cursor);
    const filters = userId
      ? await this.personalFilters(userId)
      : { creator: { $nin: await this.safety.unavailableUserIds() } };
    const query = { ...VISIBLE_QUOTE, ...filters, ...page };
    applyCategory(query, category);

    const quotes = await this.quoteModel
      .find(query)
      .sort({ createdAt: -1, _id: -1 })
      .limit(limit + 1)
      .populate('creator', 'username firstName lastName avatarUrl')
      .lean();

    const { data, pagination } = processPaginatedResults(quotes, limit, ['createdAt', '_id']);
    return {
      quotes: await this.viewer.serialize(data, userId),
      pagination: { cursor: pagination.cursor, hasMore: pagination.hasMore },
    };
  }

  async getFollowingFeed({
    userId,
    cursor = null,
    limit = 10,
    category,
  }: {
    userId: string;
    cursor?: string | null;
    limit?: number;
    category?: string;
  }) {
    const follows = (await this.followModel
      .find({ follower: userId })
      .select('following')
      .lean()) as Array<Pick<IFollow, 'following'>>;

    const followedUserIds = follows.map(f => f.following);
    const page = buildQuoteCursorQuery(cursor);

    if (!followedUserIds.length) {
      return { quotes: [], pagination: { cursor: null, hasMore: false } };
    }

    const filters = await this.personalFilters(userId);
    const query: FilterQuery<IQuote> = {
      ...filters,
      ...page,
      creator: { ...filters.creator, $in: followedUserIds },
      ...VISIBLE_QUOTE,
    };
    applyCategory(query, category);

    const quotes = await this.quoteModel
      .find(query)
      .sort({ createdAt: -1, _id: -1 })
      .limit(limit + 1)
      .populate('creator', 'username firstName lastName avatarUrl')
      .lean();

    const { data, pagination } = processPaginatedResults(quotes, limit, ['createdAt', '_id']);

    return {
      quotes: await this.viewer.serialize(data, userId),
      pagination: { cursor: pagination.cursor, hasMore: pagination.hasMore },
    };
  }

  async getUserQuotes({
    targetUserId,
    viewerId = null,
    cursor = null,
    limit = 10,
    category,
  }: {
    targetUserId: string;
    viewerId?: string | null;
    cursor?: string | null;
    limit?: number;
    category?: string;
  }) {
    if (!isObjectIdOrHexString(targetUserId)) throw new BadRequestException('Invalid user ID');
    if (!(await this.users.exists({ _id: targetUserId, isBanned: { $ne: true } })))
      throw new NotFoundException('User not found');
    if (viewerId && (await this.safety.isBlocked(viewerId, targetUserId))) {
      return { quotes: [], pagination: { cursor: null, hasMore: false }, isBlocked: true };
    }

    const query: FilterQuery<IQuote> = {
      creator: new Types.ObjectId(targetUserId),
      ...VISIBLE_QUOTE,
    };

    Object.assign(query, buildQuoteCursorQuery(cursor));
    applyCategory(query, category);

    const quotes = await this.quoteModel
      .find(query)
      .sort({ createdAt: -1, _id: -1 })
      .limit(limit + 1)
      .populate('creator', 'username firstName lastName avatarUrl')
      .lean();

    const { data, pagination } = processPaginatedResults(quotes, limit, ['createdAt', '_id']);

    return {
      quotes: await this.viewer.serialize(data, viewerId),
      pagination: { cursor: pagination.cursor, hasMore: pagination.hasMore },
    };
  }

  async getDiscoverFeed({
    userId,
    cursor = null,
    limit = 10,
    category,
  }: {
    userId?: string;
    cursor?: string | null;
    limit?: number;
    category?: string;
  }) {
    const query: FilterQuery<IQuote> = {
      ...VISIBLE_QUOTE,
      ...buildQuoteCursorQuery(cursor),
      ...(!userId && { creator: { $nin: await this.safety.unavailableUserIds() } }),
    };

    if (userId) {
      const [follows, filters] = await Promise.all([
        this.followModel.find({ follower: userId }).select('following').lean() as Promise<
          Array<Pick<IFollow, 'following'>>
        >,
        this.personalFilters(userId),
      ]);

      Object.assign(query, filters, {
        creator: {
          $nin: [userId, ...follows.map(follow => follow.following), ...filters.creator.$nin],
        },
      });
    }
    applyCategory(query, category);

    const quotes = await this.quoteModel
      .find(query)
      .sort({ createdAt: -1, _id: -1 })
      .limit(limit + 1)
      .populate('creator', 'username firstName lastName avatarUrl')
      .lean();

    const { data, pagination } = processPaginatedResults(quotes, limit, ['createdAt', '_id']);

    return {
      quotes: await this.viewer.serialize(data, userId),
      pagination: { cursor: pagination.cursor, hasMore: pagination.hasMore },
    };
  }

  private async personalFilters(userId: string) {
    const [blocked, signals, user] = await Promise.all([
      this.safety.unavailableUserIds(userId),
      this.preferenceModel.find({ userId }).lean(),
      this.users.findById(userId).select('preferences').lean(),
    ]);
    const profile = user?.preferences;
    const targets = (type: IUserContentPreference['type']) =>
      signals.filter(signal => signal.type === type).map(signal => signal.targetId);
    const authors = (profile?.authors ?? []).map(author => author.trim());
    const authorIds = [...authors, ...targets('AUTHOR')].filter(isObjectIdOrHexString);
    const namedAuthors = exactLabels(authors.filter(author => !isObjectIdOrHexString(author)));
    const quoteIds = targets('QUOTE').filter(isObjectIdOrHexString);
    const hashtags = exactLabels([...(profile?.hashtags ?? []), ...targets('TAG')], true);
    const categories = exactLabels(profile?.categories ?? []);

    return {
      creator: { $nin: [...blocked, ...authorIds] },
      ...(quoteIds.length && { _id: { $nin: quoteIds } }),
      ...(hashtags.length && { hashtags: { $nin: hashtags } }),
      ...(categories.length && { category: { $nin: categories } }),
      ...(namedAuthors.length && { author: { $nin: namedAuthors } }),
    };
  }
}
