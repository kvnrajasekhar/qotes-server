import { SafetyService } from '../safety/safety.service';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { FilterQuery, Model, Types } from 'mongoose';

import Reaction, { IReaction, REACTION_TYPES, ReactionType } from '../../models/reaction.model';
import Quote, { IQuote } from '../../models/quote.model';
import { decodeCursor, processPaginatedResults } from '../../shared/utils/cursor.util';

type ReactionAction = 'added' | 'removed' | 'updated';

interface ReactionUserRow {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  type: IReaction['type'];
  createdAt: Date;
  username: string;
  avatarUrl: string;
}

const isReactionType = (value: string): value is ReactionType =>
  REACTION_TYPES.some(reactionType => reactionType === value);

@Injectable()
export class ReactionsService {
  constructor(
    @InjectModel(Reaction.modelName) private reactionModel: Model<IReaction>,
    @InjectModel(Quote.modelName) private quoteModel: Model<IQuote>,
    private readonly safety: SafetyService
  ) {}

  async toggleReaction(userId: string, quoteId: string, type: string) {
    if (!Types.ObjectId.isValid(userId)) {
      throw new BadRequestException('Invalid user ID');
    }
    const userObjectId = new Types.ObjectId(userId);
    const quoteObjectId = this.toObjectId(quoteId, 'quote ID');
    if (!isReactionType(type)) {
      throw new BadRequestException('Invalid reaction type');
    }

    const session = await this.reactionModel.startSession();
    let action: ReactionAction | undefined;
    let oldType: IReaction['type'] | undefined;

    try {
      await session.withTransaction(async () => {
        action = undefined;
        oldType = undefined;

        await this.safety.lockActiveUser(userId, session);
        const quote = await this.quoteModel
          .findOne({
            _id: quoteObjectId,
            isHiddenBySystem: { $ne: true },
          })
          .select('creator')
          .session(session)
          .lean();
        if (!quote) {
          throw new NotFoundException('Quote not found');
        }

        await this.safety.assertCanInteract(userId, quote.creator?.toString(), session);

        const existingReaction = await this.reactionModel
          .findOne({ quote: quoteObjectId, user: userObjectId })
          .session(session);
        let nextAction: ReactionAction;

        if (!existingReaction) {
          await this.reactionModel.create([{ quote: quoteObjectId, user: userObjectId, type }], {
            session,
          });
          nextAction = 'added';
        } else if (existingReaction.type === type) {
          await this.reactionModel.deleteOne(
            {
              _id: existingReaction._id,
              quote: quoteObjectId,
              user: userObjectId,
            },
            { session }
          );
          oldType = existingReaction.type;
          nextAction = 'removed';
        } else {
          await this.reactionModel.updateOne(
            {
              _id: existingReaction._id,
              quote: quoteObjectId,
              user: userObjectId,
            },
            { $set: { type } },
            { session }
          );
          oldType = existingReaction.type;
          nextAction = 'updated';
        }

        const increments = this.getCounterIncrements(nextAction, type, oldType);
        const quoteUpdate = await this.quoteModel.updateOne(
          { _id: quoteObjectId },
          { $inc: increments },
          { session }
        );
        if (quoteUpdate.matchedCount === 0) {
          throw new NotFoundException('Quote not found');
        }
        action = nextAction;
      });
    } finally {
      await session.endSession();
    }

    if (!action) {
      throw new Error('Reaction transaction completed without an outcome');
    }

    const { breakdown, total } = await this.getReactionBreakdown(quoteId);
    return {
      quoteId,
      userReaction: action === 'removed' ? null : type,
      action,
      breakdown,
      total,
    };
  }

  async getReactionBreakdown(quoteId: string, viewerId?: string) {
    const quoteObjectId = this.toObjectId(quoteId, 'quote ID');
    await this.ensureQuoteExists(quoteObjectId, viewerId);

    const breakdown: Record<IReaction['type'], number> = {
      insightful: 0,
      empowering: 0,
      resonant: 0,
      artistic: 0,
      clap: 0,
    };
    const counts = await this.reactionModel.aggregate<{
      _id: IReaction['type'];
      count: number;
    }>([
      { $match: { quote: quoteObjectId, type: { $in: REACTION_TYPES } } },
      { $group: { _id: '$type', count: { $sum: 1 } } },
    ]);

    for (const count of counts) {
      breakdown[count._id] = count.count;
    }

    return {
      quoteId,
      breakdown,
      total: Object.values(breakdown).reduce((sum, count) => sum + count, 0),
    };
  }

  async getReactionUsers({
    quoteId,
    type,
    cursor,
    limit = 20,
    viewerId,
  }: {
    quoteId: string;
    viewerId?: string;
    type?: string;
    cursor?: string;
    limit?: number;
  }) {
    const quoteObjectId = this.toObjectId(quoteId, 'quote ID');
    await this.ensureQuoteExists(quoteObjectId, viewerId);

    if (type && !isReactionType(type)) {
      throw new BadRequestException('Invalid reaction type');
    }

    const baseQuery: FilterQuery<IReaction> = {
      quote: quoteObjectId,
      type: { $in: REACTION_TYPES },
    };
    if (viewerId) baseQuery.user = { $nin: await this.safety.blockedUserIds(viewerId) };
    if (type) {
      baseQuery.type = type;
    }

    const query: FilterQuery<IReaction> = { ...baseQuery };
    if (cursor) {
      let decodedCursor;
      try {
        decodedCursor = decodeCursor(cursor);
      } catch {
        throw new BadRequestException('Invalid reaction cursor');
      }

      if (
        typeof decodedCursor.createdAt !== 'string' ||
        Number.isNaN(Date.parse(decodedCursor.createdAt)) ||
        typeof decodedCursor._id !== 'string' ||
        !Types.ObjectId.isValid(decodedCursor._id)
      ) {
        throw new BadRequestException('Invalid reaction cursor');
      }

      const cursorDate = new Date(decodedCursor.createdAt);
      const cursorId = new Types.ObjectId(decodedCursor._id);
      query.$or = [
        { createdAt: { $lt: cursorDate } },
        { createdAt: cursorDate, _id: { $lt: cursorId } },
      ];
    }

    const [reactions, total] = await Promise.all([
      this.reactionModel.aggregate<ReactionUserRow>([
        { $match: query },
        { $sort: { createdAt: -1, _id: -1 } },
        { $limit: limit + 1 },
        {
          $lookup: {
            from: 'users',
            localField: 'user',
            foreignField: '_id',
            as: 'user',
          },
        },
        { $unwind: '$user' },
        {
          $project: {
            _id: 1,
            userId: '$user._id',
            type: 1,
            createdAt: 1,
            username: '$user.username',
            avatarUrl: '$user.avatarUrl',
          },
        },
      ]),
      this.reactionModel.countDocuments(baseQuery),
    ]);

    const { data, pagination } = processPaginatedResults(reactions, limit, ['createdAt', '_id']);

    return {
      users: data.map(({ userId, username, avatarUrl, type: reactionType, createdAt }) => ({
        _id: userId,
        username,
        avatarUrl,
        type: reactionType,
        reactedAt: createdAt,
      })),
      pagination: {
        ...pagination,
        total,
      },
    };
  }

  private getCounterIncrements(
    action: ReactionAction,
    type: ReactionType,
    oldType?: IReaction['type']
  ): Record<string, number> {
    const increments: Record<string, number> = {};

    if (action === 'added') {
      increments[`reactions.${type}`] = 1;
    } else if (action === 'removed') {
      increments[`reactions.${oldType}`] = -1;
    } else {
      if (oldType && isReactionType(oldType)) increments[`reactions.${oldType}`] = -1;
      increments[`reactions.${type}`] = 1;
    }

    return increments;
  }

  private async ensureQuoteExists(quoteId: Types.ObjectId, viewerId?: string) {
    const blocked = viewerId ? await this.safety.blockedUserIds(viewerId) : [];
    const quote = await this.quoteModel.exists({
      _id: quoteId,
      isHiddenBySystem: { $ne: true },
      creator: { $nin: blocked },
    });
    if (!quote) throw new NotFoundException('Quote not found');
  }

  private toObjectId(value: string, label: string): Types.ObjectId {
    if (!Types.ObjectId.isValid(value)) {
      throw new BadRequestException(`Invalid ${label}`);
    }
    return new Types.ObjectId(value);
  }
}
