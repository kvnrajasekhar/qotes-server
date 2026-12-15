import { VISIBLE_QUOTE } from '../quotes/quote-visibility';
import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, PipelineStage, Types, isObjectIdOrHexString } from 'mongoose';
import { createHash } from 'crypto';
import { IUser } from '../../models/user.model';
import { IQuote } from '../../models/quote.model';
import { SafetyService } from '../safety/safety.service';
import { QuoteViewerService } from '../quotes/quote-viewer.service';
import {
  decodeCursor,
  encodeCursor,
  processPaginatedResults,
} from '../../shared/utils/cursor.util';
import { SearchDto } from './search.dto';

export function literalSearch(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function searchCursor(cursor: string | undefined, scope: string, type: SearchDto['type']) {
  if (!cursor) return {};
  try {
    const row = decodeCursor(cursor);
    if (row.scope !== scope || !Number.isFinite(row.score)) throw new Error();
    if (type === 'hashtags') {
      if (typeof row._id !== 'string' || row._id.length > 100) throw new Error();
    } else if (!isObjectIdOrHexString(row._id)) throw new Error();
    const id = type === 'hashtags' ? row._id : new Types.ObjectId(String(row._id));
    return { $or: [{ score: { $lt: row.score } }, { score: row.score, _id: { $gt: id } }] };
  } catch {
    throw new BadRequestException('Invalid search cursor');
  }
}

@Injectable()
export class SearchService {
  constructor(
    @InjectModel('User') private readonly users: Model<IUser>,
    @InjectModel('Quote') private readonly quotes: Model<IQuote>,
    private readonly safety: SafetyService,
    private readonly viewer: QuoteViewerService
  ) {}

  async search({ q, type = 'quotes', cursor, limit = 20 }: SearchDto, viewerId?: string) {
    const scope = createHash('sha256')
      .update(JSON.stringify([q, type, viewerId ?? '']))
      .digest('hex');
    const after = searchCursor(cursor, scope, type);
    const blocked = viewerId ? await this.safety.blockedUserIds(viewerId) : [];
    const hashtagQuery = type === 'quotes' && q.startsWith('#');
    const term = type === 'hashtags' || hashtagQuery ? q.replace(/^#/, '') : q;
    if (!term) throw new BadRequestException('Enter a hashtag to search');
    const escaped = literalSearch(term);
    const contains = new RegExp(escaped, 'i');
    const prefix = new RegExp('^' + escaped, 'i');
    const exact = new RegExp('^' + escaped + '$', 'i');
    const quoteMatch = hashtagQuery
      ? { hashtags: new RegExp('^#?' + escaped + '$', 'i') }
      : { $or: [{ text: contains }, { author: contains }, { hashtags: contains }] };
    const pipeline: PipelineStage[] = [];
    if (type === 'users') {
      pipeline.push(
        {
          $match: {
            _id: { $nin: blocked },
            isBanned: { $ne: true },
            $or: [{ username: contains }, { firstName: contains }, { lastName: contains }],
          },
        },
        {
          $set: {
            score: {
              $add: [
                {
                  $cond: [
                    { $regexMatch: { input: { $ifNull: ['$username', ''] }, regex: exact } },
                    100,
                    0,
                  ],
                },
                {
                  $cond: [
                    { $regexMatch: { input: { $ifNull: ['$username', ''] }, regex: prefix } },
                    50,
                    0,
                  ],
                },
              ],
            },
          },
        }
      );
    } else {
      pipeline.push(
        {
          $match: {
            ...VISIBLE_QUOTE,
            creator: { $nin: blocked },
            ...(type === 'quotes' ? quoteMatch : { hashtags: new RegExp('^#?' + escaped, 'i') }),
          },
        },
        {
          $lookup: {
            from: this.users.collection.name,
            localField: 'creator',
            foreignField: '_id',
            as: 'account',
          },
        },
        {
          $match: {
            'account.isBanned': { $ne: true },
            $or: [{ creator: null }, { 'account.0': { $exists: true } }],
          },
        }
      );
      if (type === 'hashtags') {
        pipeline.push(
          { $unwind: '$hashtags' },
          { $set: { tag: { $toLower: { $ltrim: { input: '$hashtags', chars: '#' } } } } },
          { $match: { tag: prefix } },
          { $group: { _id: { tag: '$tag', quote: '$_id' } } },
          { $group: { _id: '$_id.tag', score: { $sum: 1 } } }
        );
      } else {
        pipeline.push({
          $set: {
            score: {
              $cond: [{ $regexMatch: { input: { $ifNull: ['$text', ''] }, regex: exact } }, 100, 0],
            },
          },
        });
      }
    }
    pipeline.push({ $match: after }, { $sort: { score: -1, _id: 1 } }, { $limit: limit + 1 });
    if (type === 'users')
      pipeline.push({
        $project: {
          username: 1,
          firstName: 1,
          lastName: 1,
          avatarUrl: 1,
          bio: 1,
          stats: 1,
          score: 1,
        },
      });
    if (type === 'quotes') pipeline.push({ $unset: ['account', 'imageUrl'] });
    const model = type === 'users' ? this.users : this.quotes;
    // shortcut: literal matching scans candidates, add indexed search when measured traffic requires it.
    const rows = await model.aggregate(pipeline).option({ maxTimeMS: 5000 });
    const { data, pagination } = processPaginatedResults(rows, limit, ['score', '_id']);
    if (pagination.cursor) {
      pagination.cursor = encodeCursor({ ...decodeCursor(pagination.cursor), scope });
    }
    let items = data.map(({ score: _score, ...row }) => row);
    if (type === 'hashtags') items = data.map(row => ({ tag: row._id, usageCount: row.score }));
    if (type === 'quotes') {
      const populated = await this.quotes.populate(items, {
        path: 'creator',
        select: 'username firstName lastName avatarUrl',
      });
      items = await this.viewer.serialize(populated, viewerId);
    }
    return { type, items, pagination };
  }
}
