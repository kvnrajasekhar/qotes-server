import { VISIBLE_QUOTE } from '../quotes/quote-visibility';
import { CacheInvalidationService } from '../../infrastructure/cache/cache-invalidation.service';
import { INotification } from '../../models/notification.model';
import { writeActivity, publishActivity } from '../notifications/activity.util';
import { SafetyService } from '../safety/safety.service';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { FilterQuery, Model, Types } from 'mongoose';

import Reaction, { IReaction, REACTION_TYPES, ReactionType } from '../../models/reaction.model';
import Quote, { IQuote } from '../../models/quote.model';
import ReactionToggle, { IReactionToggle } from '../../models/reactionToggle.model';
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
    @InjectModel(ReactionToggle.modelName) private toggleModel: Model<IReactionToggle>,
    private readonly safety: SafetyService,
    private readonly cache: CacheInvalidationService
  ) {}

  async toggleReaction(userId: string, quoteId: string, type: string, idempotencyKey?: string) {
    if (!Types.ObjectId.isValid(userId)) {
      throw new BadRequestException('Invalid user ID');
    }
    const userObjectId = new Types.ObjectId(userId);
    const quoteObjectId = this.toObjectId(quoteId, 'quote ID');
    if (!isReactionType(type)) {
      throw new BadRequestException('Invalid reaction type');
    }

    const session = await this.reactionModel.startSession();
    let event: INotification | undefined;
    let action: ReactionAction | undefined;
    let oldType: IReaction['type'] | undefined;
    let replay: Record<string, unknown> | undefined;
    let committedResponse: Record<string, unknown> | undefined;

    try {
      await session.withTransaction(async () => {
        event = undefined;
        action = undefined;
        oldType = undefined;

        await this.safety.lockActiveUser(userId, session);
        const quote = await this.quoteModel
          .findOne({
            _id: quoteObjectId,
            ...VISIBLE_QUOTE,
            creator: { $nin: await this.safety.unavailableUserIds(userId, session) },
          })
          .select('creator')
          .session(session)
          .lean();
        if (!quote) {
          throw new NotFoundException('Quote not found');
        }
        await this.safety.assertQuoteAvailable(quoteId, session);

        await this.safety.assertCanInteract(userId, quote.creator?.toString(), session);

        if (idempotencyKey) {
          const prior = await this.toggleModel
            .findOne({ user: userObjectId, quote: quoteObjectId, key: idempotencyKey })
            .session(session)
            .lean();
          if (prior) {
            if (prior.type !== type)
              throw new ConflictException('Idempotency-Key was reused with a different reaction');
            replay = prior.response;
            return;
          }
          await this.toggleModel.create(
            [{ user: userObjectId, quote: quoteObjectId, key: idempotencyKey, type, response: {} }],
            { session }
          );
        }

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
        const quoteUpdate = await this.quoteModel
          .findOneAndUpdate(
            { _id: quoteObjectId, ...VISIBLE_QUOTE },
            { $inc: increments },
            { session, new: true }
          )
          .select('reactions')
          .lean();
        if (!quoteUpdate) {
          throw new NotFoundException('Quote not found');
        }
        if (
          quote.creator &&
          String(quote.creator) !== userId &&
          process.env.NOTIFICATIONS_ENABLED === 'true'
        ) {
          await this.reactionModel.db.model('Notification').deleteMany(
            {
              recipient: quote.creator,
              sender: userId,
              referenceId: quoteObjectId,
              type: 'LIKE_QUOTE',
            },
            { session }
          );
          if (nextAction !== 'removed')
            event = await writeActivity(this.reactionModel.db, session, {
              recipient: String(quote.creator),
              sender: userId,
              type: 'LIKE_QUOTE',
              message: 'Someone reacted to your quote',
              referenceId: quoteId,
              referenceType: 'Quote',
              metadata: { reactionType: type },
            });
        }
        action = nextAction;
        const breakdown: Record<ReactionType, number> = {
          insightful: 0,
          empowering: 0,
          resonant: 0,
          artistic: 0,
          clap: 0,
        };
        for (const type of REACTION_TYPES)
          breakdown[type] = Number(
            (quoteUpdate.reactions instanceof Map
              ? quoteUpdate.reactions.get(type)
              : quoteUpdate.reactions?.[type]) ?? 0
          );
        committedResponse = {
          quoteId,
          userReaction: nextAction === 'removed' ? null : type,
          action: nextAction,
          breakdown,
          total: Object.values(breakdown).reduce((sum, count) => sum + count, 0),
        };
        if (idempotencyKey) {
          await this.toggleModel.updateOne(
            { user: userObjectId, quote: quoteObjectId, key: idempotencyKey },
            { $set: { response: committedResponse } },
            { session }
          );
        }
      });
    } catch (error) {
      if (idempotencyKey && (error as { code?: number })?.code === 11000) {
        const prior = await this.toggleModel
          .findOne({ user: userObjectId, quote: quoteObjectId, key: idempotencyKey })
          .lean();
        if (prior?.type === type && Object.keys(prior.response ?? {}).length) return prior.response;
        if (prior)
          throw new ConflictException('Idempotency-Key was reused with a different reaction');
      }
      throw error;
    } finally {
      await session.endSession();
    }

    publishActivity(event);
    if (replay) return replay;
    if (committedResponse) {
      this.cache.emitQuoteUpdated(quoteId);
      return committedResponse;
    }

    if (!action) {
      throw new Error('Reaction transaction completed without an outcome');
    }

    throw new Error('Reaction transaction completed without a stored response');
  }

  async getReactionBreakdown(quoteId: string, viewerId?: string) {
    const quoteObjectId = this.toObjectId(quoteId, 'quote ID');
    const quote = await this.ensureQuoteExists(quoteObjectId, viewerId);
    const breakdown = Object.fromEntries(
      REACTION_TYPES.map(type => [
        type,
        Number(
          (quote.reactions instanceof Map ? quote.reactions.get(type) : quote.reactions?.[type]) ??
            0
        ),
      ])
    ) as Record<ReactionType, number>;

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
    baseQuery.user = { $nin: await this.safety.unavailableUserIds(viewerId) };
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
        {
          $lookup: {
            from: 'users',
            localField: 'user',
            foreignField: '_id',
            as: 'user',
          },
        },
        { $unwind: '$user' },
        { $match: { 'user.isBanned': { $ne: true } } },
        { $limit: limit + 1 },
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
    const blocked = await this.safety.unavailableUserIds(viewerId);
    const quote = await this.quoteModel
      .findOne({
        _id: quoteId,
        ...VISIBLE_QUOTE,
        creator: { $nin: blocked },
      })
      .select('reactions')
      .lean();
    if (!quote) throw new NotFoundException('Quote not found');
    await this.safety.assertQuoteAvailable(String(quoteId));
    return quote;
  }

  private toObjectId(value: string, label: string): Types.ObjectId {
    if (!Types.ObjectId.isValid(value)) {
      throw new BadRequestException(`Invalid ${label}`);
    }
    return new Types.ObjectId(value);
  }
}
