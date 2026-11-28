import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import mongoose from 'mongoose';

import User, { IUser } from '../../models/user.model';
import Quote, { IQuote } from '../../models/quote.model';
import {
  decodeCursor,
  buildCursorQuery,
  processPaginatedResults,
} from '../../shared/utils/cursor.util';
import { SearchCacheService } from '../../infrastructure/cache/search.cache';
import { CacheInvalidationService } from '../../infrastructure/cache/cache-invalidation.service';

@Injectable()
export class SearchService {
  constructor(
    @InjectModel(User.modelName) private userModel: Model<IUser>,
    @InjectModel(Quote.modelName) private quoteModel: Model<IQuote>,
    private readonly searchCache: SearchCacheService,
    private readonly cacheInvalidation: CacheInvalidationService
  ) {}

  async searchUsers({
    query,
    cursor = null,
    limit = 20,
  }: {
    query: string;
    cursor?: string | null;
    limit?: number;
  }) {
    if (!query || !query.trim()) {
      return {
        users: [],
        pagination: { cursor: null, hasMore: false },
      };
    }

    // Use cache for user search results
    const search = async () => {
      const escaped = query.replace(/[*+?^${}()|[\]\\]/g, '\\$&');
      const exactRegex = new RegExp(`^${escaped}$`, 'i');
      const prefixRegex = new RegExp(`^${escaped}`, 'i');
      const containsRegex = new RegExp(escaped, 'i');

      const pipeline: mongoose.PipelineStage[] = [
        {
          $match: {
            $or: [
              { username: containsRegex },
              { firstName: containsRegex },
              { lastName: containsRegex },
            ],
          },
        },
        {
          $addFields: {
            score: {
              $add: [
                {
                  $cond: [{ $regexMatch: { input: '$username', regex: exactRegex } }, 100, 0],
                },
                {
                  $cond: [{ $regexMatch: { input: '$username', regex: prefixRegex } }, 60, 0],
                },
                {
                  $cond: [{ $regexMatch: { input: '$firstName', regex: prefixRegex } }, 40, 0],
                },
                {
                  $cond: [{ $regexMatch: { input: '$lastName', regex: prefixRegex } }, 40, 0],
                },
                {
                  $cond: [{ $regexMatch: { input: '$username', regex: containsRegex } }, 20, 0],
                },
                {
                  $cond: [
                    {
                      $regexMatch: { input: '$firstName', regex: containsRegex },
                    },
                    10,
                    0,
                  ],
                },
                {
                  $cond: [{ $regexMatch: { input: '$lastName', regex: containsRegex } }, 10, 0],
                },
                { $cond: [{ $gt: ['$stats.followerCount', 1000] }, 15, 0] },
              ],
            },
          },
        },
        { $match: { score: { $gt: 0 } } },
      ];

      if (cursor) {
        const decoded = decodeCursor(cursor);
        pipeline.push({
          $match: {
            $or: [
              { score: { $lt: decoded.score } },
              {
                score: decoded.score,
                _id: { $gt: new mongoose.Types.ObjectId(String(decoded.id)) },
              },
            ],
          },
        });
      }

      pipeline.push(
        { $sort: { score: -1, _id: 1 } },
        { $limit: limit + 1 },
        { $project: { password: 0, __v: 0 } }
      );

      const users = await this.userModel.aggregate(pipeline);
      const { data, pagination } = processPaginatedResults(users, limit, ['score', '_id']);

      return {
        users: data,
        pagination,
      };
    };

    return cursor ? search() : this.searchCache.getUserSearchResults(query + ':' + limit, search);
  }

  async searchGlobal({
    query,
    type = 'all',
    limit = 20,
    cursor = {} as Record<string, string | null>,
  }) {
    if (!query || !query.trim()) {
      return {
        results: { users: [], quotes: [], hashtags: [] },
        pagination: { cursor: null, hasMore: false },
      };
    }

    const escaped = query.replace(/[*+?^${}()|[\]\\]/g, '\\$&');
    const containsRegex = new RegExp(escaped, 'i');
    const prefixRegex = new RegExp(`^${escaped}`, 'i');

    const results: { users: unknown[]; quotes: unknown[]; hashtags: unknown[] } = {
      users: [],
      quotes: [],
      hashtags: [],
    };

    const cursors: Record<string, unknown> = {};

    if (type === 'all' || type === 'users') {
      const userResult = await this.searchUsers({
        query,
        cursor: cursor.users || null,
        limit,
      });

      results.users = userResult.users;
      cursors.users = userResult.pagination.cursor;
    }

    if (type === 'all' || type === 'quotes') {
      // Use cache for quote search results
      const searchQuotes = async () => {
        const quoteQuery: Record<string, unknown> = {
          isHiddenBySystem: false,
          $or: [{ text: containsRegex }, { hashtags: prefixRegex }],
        };

        if (cursor?.quotes) {
          Object.assign(quoteQuery, buildCursorQuery(cursor.quotes, 'createdAt', -1));
        }

        const quotes = await this.quoteModel
          .find(quoteQuery)
          .select('-imageUrl')
          .sort({ createdAt: -1 })
          .limit(limit + 1)
          .populate('creator', 'username avatarUrl')
          .lean();

        const { data: quoteData, pagination: quotePagination } = processPaginatedResults(
          quotes,
          limit,
          ['createdAt']
        );

        return { quotes: quoteData, pagination: quotePagination };
      };
      const quotePage = cursor?.quotes
        ? await searchQuotes()
        : await this.searchCache.getQuoteSearchResults(query + ':' + limit, searchQuotes);
      cursors.quotes = quotePage.pagination.cursor;
      results.quotes = quotePage.quotes;
    }

    if (type === 'all' || type === 'hashtags') {
      // Use cache for hashtag search results
      results.hashtags = await this.searchCache.getHashtagSearchResults(query, async () => {
        const hashtags = await this.quoteModel.aggregate([
          { $match: { hashtags: prefixRegex } },
          { $unwind: '$hashtags' },
          { $match: { hashtags: prefixRegex } },
          { $group: { _id: '$hashtags', count: { $sum: 1 } } },
          { $sort: { count: -1 } },
          { $limit: Math.ceil(limit / 3) },
        ]);

        return hashtags.map((h: { _id: string; count: number }) => ({
          tag: h._id,
          usageCount: h.count,
        }));
      });
    }

    return {
      results,
      pagination: {
        cursor: cursors,
        hasMore: Object.values(cursors).some(Boolean),
      },
    };
  }
}
