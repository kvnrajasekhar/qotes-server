import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { FilterQuery, isObjectIdOrHexString, Model, Types } from 'mongoose';

import type { IQuote } from '../../models/quote.model';
import type { IFollow } from '../../models/follow.model';
import { SafetyService } from '../safety/safety.service';
import { QuoteViewerService } from '../quotes/quote-viewer.service';
import type { IUserContentPreference } from '../../models/userContentPreference.model';
import {
  buildCompoundCursorQuery,
  decodeCursor,
  processPaginatedResults,
} from '../../shared/utils/cursor.util';

@Injectable()
export class FeedsService {
  constructor(
    @InjectModel('Quote') private readonly quoteModel: Model<IQuote>,
    @InjectModel('Follow') private readonly followModel: Model<IFollow>,
    private readonly safety: SafetyService,
    private readonly viewer: QuoteViewerService,
    @InjectModel('UserContentPreference')
    private readonly preferenceModel: Model<IUserContentPreference>
  ) {}

  async getGlobalFeed({
    userId,
    cursor = null,
    limit = 10,
  }: {
    userId?: string;
    cursor?: string | null;
    limit?: number;
  }) {
    const query: FilterQuery<IQuote> = { isHiddenBySystem: { $ne: true } };

    if (userId) {
      const [blockedUserIds, preferences] = await Promise.all([
        this.safety.blockedUserIds(userId),
        this.preferenceModel.find({ userId }).lean(),
      ]);

      const excludedQuoteIds = preferences
        .filter(p => p.type === 'QUOTE')
        .map(p => new Types.ObjectId(p.targetId));
      const excludedAuthors = preferences
        .filter(p => p.type === 'AUTHOR')
        .map(p => new Types.ObjectId(p.targetId));
      const excludedTags = preferences.filter(p => p.type === 'TAG').map(p => p.targetId);

      const finalExcludedCreators = [
        ...new Set([
          ...blockedUserIds.map(id => id.toString()),
          ...excludedAuthors.map(id => id.toString()),
        ]),
      ].map(id => new Types.ObjectId(id));

      if (excludedQuoteIds.length) query._id = { $nin: excludedQuoteIds };
      if (finalExcludedCreators.length) query.creator = { $nin: finalExcludedCreators };
      if (excludedTags.length) query.hashtags = { $nin: excludedTags };
    }

    if (cursor) {
      Object.assign(query, this.cursorQuery(cursor));
    }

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
  }: {
    userId: string;
    cursor?: string | null;
    limit?: number;
  }) {
    const follows = (await this.followModel
      .find({ follower: userId })
      .select('following')
      .lean()) as Array<Pick<IFollow, 'following'>>;

    let followedUserIds = follows.map(f => f.following);

    if (!followedUserIds.length) {
      return { quotes: [], pagination: { cursor: null, hasMore: false } };
    }

    const blockedIds = new Set((await this.safety.blockedUserIds(userId)).map(String));
    followedUserIds = followedUserIds.filter(id => !blockedIds.has(id.toString()));

    const preferences = await this.preferenceModel.find({ userId }).lean();
    const excludedQuoteIds = preferences
      .filter(p => p.type === 'QUOTE')
      .map(p => new Types.ObjectId(p.targetId));
    const excludedTags = preferences.filter(p => p.type === 'TAG').map(p => p.targetId);

    const query: FilterQuery<IQuote> = {
      creator: { $in: followedUserIds },
      isHiddenBySystem: { $ne: true },
    };

    if (excludedQuoteIds.length) query._id = { $nin: excludedQuoteIds };
    if (excludedTags.length) query.hashtags = { $nin: excludedTags };

    if (cursor) {
      Object.assign(query, this.cursorQuery(cursor));
    }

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
  }: {
    targetUserId: string;
    viewerId?: string | null;
    cursor?: string | null;
    limit?: number;
  }) {
    if (!isObjectIdOrHexString(targetUserId)) throw new BadRequestException('Invalid user ID');
    if (viewerId && (await this.safety.isBlocked(viewerId, targetUserId))) {
      return { quotes: [], pagination: { cursor: null, hasMore: false }, isBlocked: true };
    }

    const query: FilterQuery<IQuote> = {
      creator: new Types.ObjectId(targetUserId),
      isHiddenBySystem: { $ne: true },
    };

    if (cursor) {
      Object.assign(query, this.cursorQuery(cursor));
    }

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
  }: {
    userId?: string;
    cursor?: string | null;
    limit?: number;
  }) {
    const query: FilterQuery<IQuote> = { isHiddenBySystem: { $ne: true } };

    if (userId) {
      // Fetch followed users, blocks, and content preferences in parallel
      const [follows, blockedUserIds, preferences] = await Promise.all([
        this.followModel.find({ follower: userId }).select('following').lean() as Promise<
          Array<Pick<IFollow, 'following'>>
        >,
        this.safety.blockedUserIds(userId),
        this.preferenceModel.find({ userId }).lean(),
      ]);

      const followedUserIds = follows.map(f => f.following.toString());

      const excludedAuthors = preferences
        .filter(p => p.type === 'AUTHOR')
        .map(p => p.targetId.toString());

      const excludedQuoteIds = preferences
        .filter(p => p.type === 'QUOTE')
        .map(p => new Types.ObjectId(p.targetId));

      const excludedTags = preferences.filter(p => p.type === 'TAG').map(p => p.targetId);

      // Filter out self, followed users, blocked users, and excluded authors
      const excludedCreators = [
        ...new Set([
          userId.toString(),
          ...followedUserIds,
          ...blockedUserIds.map(String),
          ...excludedAuthors,
        ]),
      ].map(id => new Types.ObjectId(id));

      query.creator = { $nin: excludedCreators };
      if (excludedQuoteIds.length) query._id = { $nin: excludedQuoteIds };
      if (excludedTags.length) query.hashtags = { $nin: excludedTags };
    }

    if (cursor) {
      Object.assign(query, this.cursorQuery(cursor));
    }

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

  private cursorQuery(cursor: string) {
    try {
      const { createdAt, _id } = decodeCursor(cursor);
      if (typeof createdAt !== 'string' || Number.isNaN(Date.parse(createdAt))) {
        throw new Error('Invalid cursor timestamp');
      }
      // Older global and profile feed cursors contain only a timestamp.
      if (_id === undefined) return { createdAt: { $lt: createdAt } };
      if (!isObjectIdOrHexString(_id)) throw new Error('Invalid cursor quote ID');
      return buildCompoundCursorQuery(cursor, ['createdAt', '_id'], [-1, -1]);
    } catch (cause) {
      throw new BadRequestException('Invalid feed cursor', { cause });
    }
  }
}
