import { unavailableUserIds } from './visibility.util';
import { deletionVisible } from '../quotes/deletion-visibility';
import { buildQuoteCursorQuery, processPaginatedResults } from '../../shared/utils/cursor.util';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, isObjectIdOrHexString, Model } from 'mongoose';

import { IUserBlock } from '../../models/block.model';
import { IReport } from '../../models/report.model';
import { IUser } from '../../models/user.model';
import { IQuote } from '../../models/quote.model';
import { IFollow } from '../../models/follow.model';
import { IReportStats } from '../../models/reportStats.model';
import { CacheInvalidationService } from '../../infrastructure/cache/cache-invalidation.service';

import type { ReportDto } from './safety.dto';

@Injectable()
export class SafetyService {
  constructor(
    @InjectModel('Block') private readonly blockModel: Model<IUserBlock>,
    @InjectModel('Report') private readonly reportModel: Model<IReport>,
    @InjectModel('User') private readonly userModel: Model<IUser>,
    @InjectModel('Quote') private readonly quoteModel: Model<IQuote>,
    @InjectModel('Follow') private readonly followModel: Model<IFollow>,
    @InjectModel('ReportStats') private readonly reportStatsModel: Model<IReportStats>,
    private readonly cacheInvalidation: CacheInvalidationService
  ) {}

  // Serialize activity with account deletion and block changes.
  async lockActiveUser(userId: string, session: ClientSession) {
    const user = await this.userModel.updateOne(
      { _id: userId, isBanned: { $ne: true } },
      { $currentDate: { updatedAt: true } },
      { session, timestamps: false }
    );
    if (!user.matchedCount) throw new UnauthorizedException('User account is unavailable');
  }

  async blockedUserIds(userId: string, session?: ClientSession) {
    const blocks = await this.blockModel
      .find({
        $or: [{ blocker: userId }, { blocked: userId }],
      })
      .session(session ?? null)
      .lean();
    return blocks.map(block => (String(block.blocker) === userId ? block.blocked : block.blocker));
  }

  async unavailableUserIds(viewerId?: string | null, session?: ClientSession) {
    return unavailableUserIds(this.userModel.db, viewerId, session);
  }

  async assertQuoteAvailable(id: string, session?: ClientSession) {
    const quote = await this.quoteModel
      .findById(id)
      .session(session ?? null)
      .lean();
    if (
      !quote ||
      !(await deletionVisible(this.quoteModel.db, [quote], session, Boolean(session))).length
    )
      throw new NotFoundException('Quote not found');
  }

  async isBlocked(userId: string, targetId: string, session?: ClientSession) {
    return Boolean(
      await this.blockModel
        .exists({
          $or: [
            { blocker: userId, blocked: targetId },
            { blocker: targetId, blocked: userId },
          ],
        })
        .session(session ?? null)
    );
  }

  async assertCanInteract(userId: string, targetId?: string, session?: ClientSession) {
    if (targetId && userId !== targetId && (await this.isBlocked(userId, targetId, session))) {
      throw new ForbiddenException('Interaction blocked');
    }
  }

  async listBlocks(userId: string, cursor?: string) {
    const rows = await this.blockModel
      .find({ blocker: userId, ...buildQuoteCursorQuery(cursor) })
      .sort({ createdAt: -1, _id: -1 })
      .limit(21)
      .populate({
        path: 'blocked',
        select: 'username avatarUrl',
        match: { isBanned: { $ne: true } },
        transform: (doc: IUser | null, id: unknown) =>
          doc ?? { _id: id, username: 'Unavailable account' },
      })
      .lean();
    const { data, pagination } = processPaginatedResults(rows, 20, ['createdAt', '_id']);
    return {
      blocks: data.map(row => ({ _id: row._id, user: row.blocked, createdAt: row.createdAt })),
      pagination,
    };
  }

  async setBlock(blocker: string, targetId: string, blocked: boolean) {
    if (!isObjectIdOrHexString(targetId)) throw new BadRequestException('Invalid user ID');
    targetId = targetId.toLowerCase();
    if (blocker === targetId) throw new BadRequestException('Users cannot block themselves');

    const filter = { blocker, blocked: targetId };
    if (!blocked) {
      await this.blockModel.deleteOne(filter);
    } else {
      await this.blockModel.db.transaction(async session => {
        await this.lockActiveUser(blocker, session);
        if (!(await this.userModel.exists({ _id: targetId }).session(session))) {
          throw new NotFoundException('User not found');
        }

        const outgoing = await this.followModel.deleteOne(
          { follower: blocker, following: targetId },
          { session }
        );
        const incoming = await this.followModel.deleteOne(
          { follower: targetId, following: blocker },
          { session }
        );
        // Write the same user records as follow toggles so concurrent changes retry.
        await this.userModel.updateOne(
          { _id: blocker },
          {
            $inc: {
              'stats.followingCount': -outgoing.deletedCount,
              'stats.followerCount': -incoming.deletedCount,
            },
          },
          { session }
        );
        await this.userModel.updateOne(
          { _id: targetId },
          {
            $inc: {
              'stats.followingCount': -incoming.deletedCount,
              'stats.followerCount': -outgoing.deletedCount,
            },
          },
          { session }
        );
        await this.blockModel.updateOne(
          filter,
          { $setOnInsert: filter },
          { upsert: true, session }
        );
      });
    }

    this.cacheInvalidation.emitFollowToggled(blocker, targetId);
    this.cacheInvalidation.emitFollowToggled(targetId, blocker);
    return { blocked };
  }

  async report(reporterId: string, body: ReportDto) {
    const {
      username,
      targetType,
      targetId,
      reason,
      details,
    }: {
      username?: string;
      targetType?: string;
      targetId?: string;
      reason?: string;
      details?: string;
    } = body ?? {};
    const legacy =
      typeof username === 'string' && targetType === undefined && targetId === undefined;
    if (
      (!legacy &&
        (username !== undefined ||
          !['quote', 'user', 'comment'].includes(targetType) ||
          typeof targetId !== 'string' ||
          !isObjectIdOrHexString(targetId))) ||
      ((!legacy || reason !== undefined) &&
        (typeof reason !== 'string' || !reason.trim() || reason.length > 500)) ||
      (details !== undefined && (typeof details !== 'string' || details.length > 2000)) ||
      (legacy && (!username.trim() || username.length > 100))
    )
      throw new BadRequestException('Invalid report target, reason, or details');

    const type = targetType === 'quote' ? 'QUOTE' : targetType === 'comment' ? 'COMMENT' : 'USER';
    try {
      return await this.reportModel.db.transaction(async session => {
        await this.lockActiveUser(reporterId, session);
        const targetQuery =
          type === 'QUOTE'
            ? this.quoteModel.exists({ _id: targetId })
            : type === 'COMMENT'
              ? this.reportModel.db
                  .model('Comment')
                  .exists({ _id: targetId, isDeleted: { $ne: true } })
              : this.userModel.exists(legacy ? { username: username.trim() } : { _id: targetId });
        const target = await targetQuery.session(session);
        if (!target) throw new NotFoundException('Report target not found');

        const [report] = await this.reportModel.create(
          [
            {
              reporterId,
              targetId: target._id,
              targetType: type,
              reason: reason?.trim(),
              details: details?.trim(),
            },
          ],
          { session }
        );
        const stats = await this.reportStatsModel.findOneAndUpdate(
          { targetId: target._id },
          {
            targetType: type,
            $inc: { totalReports: 1 },
            lastReportedAt: new Date(),
            status: 'PENDING',
          },
          { upsert: true, new: true, session }
        );
        return { reportId: report._id, status: stats.status };
      });
    } catch (error) {
      if (error?.code === 11000 && error?.keyPattern?.reporterId) {
        throw new ConflictException('Already reported');
      }
      throw error;
    }
  }
}
