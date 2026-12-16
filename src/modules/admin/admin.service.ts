import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, isObjectIdOrHexString, Model } from 'mongoose';
import { IUser } from '../../models/user.model';
import { IQuote } from '../../models/quote.model';
import { IReport } from '../../models/report.model';
import { IReportStats } from '../../models/reportStats.model';
import { IModerationAction } from '../../models/moderationAction.model';
import { buildCursorQuery, processPaginatedResults } from '../../shared/utils/cursor.util';
import { UserPageDto } from '../../shared/validation/cursor-page.dto';
import { CommentsService } from '../comments/comments.service';
import { CacheInvalidationService } from '../../infrastructure/cache/cache-invalidation.service';
import { getIO } from '../notifications/notification.socket';
import { ModerationDecisionDto, ReportQueueDto } from './admin.dto';

function validId(id: string) {
  if (!isObjectIdOrHexString(id)) throw new BadRequestException('Invalid moderation ID');
}

@Injectable()
export class AdminService {
  constructor(
    @InjectModel('User') private readonly users: Model<IUser>,
    @InjectModel('Quote') private readonly quotes: Model<IQuote>,
    @InjectModel('Report') private readonly reports: Model<IReport>,
    @InjectModel('ReportStats') private readonly cases: Model<IReportStats>,
    @InjectModel('ModerationAction') private readonly actions: Model<IModerationAction>,
    private readonly comments: CommentsService,
    private readonly cache: CacheInvalidationService
  ) {}

  async reportQueue({ cursor, limit = 20, status = 'PENDING' }: ReportQueueDto) {
    const rows = await this.cases
      .find({ status, ...buildCursorQuery(cursor, '_id') })
      .sort({ _id: -1 })
      .limit(limit + 1)
      .lean();
    const { data, pagination } = processPaginatedResults(rows, limit, ['_id']);
    return { cases: data, pagination };
  }

  private async getCase(id: string, session?: ClientSession) {
    validId(id);
    const row = await this.cases
      .findById(id)
      .session(session ?? null)
      .lean();
    if (!row) throw new NotFoundException('Moderation case not found');
    return row;
  }

  async reportDetail(id: string, { cursor, limit = 20 }: UserPageDto) {
    const row = await this.getCase(id);
    const reports = await this.reports
      .find({
        targetId: row.targetId,
        targetType: row.targetType,
        ...buildCursorQuery(cursor, '_id'),
      })
      .sort({ _id: -1 })
      .limit(limit + 1)
      .lean();
    const model = this.cases.db.model(
      row.targetType === 'QUOTE' ? 'Quote' : row.targetType === 'COMMENT' ? 'Comment' : 'User'
    );
    const fields =
      row.targetType === 'USER'
        ? 'username firstName lastName bio isBanned'
        : row.targetType === 'QUOTE'
          ? 'text author creator isRequote parentQuoteId isHiddenBySystem +isHiddenByModerator'
          : 'text author quote parentComment isDeleted';
    const target = await model.findById(row.targetId).select(fields).lean();
    const { data, pagination } = processPaginatedResults(reports, limit, ['_id']);
    return { case: row, target, reports: data, pagination };
  }

  async history(id: string | undefined, { cursor, limit = 20 }: UserPageDto) {
    if (id) validId(id);
    const rows = await this.actions
      .find({ ...(id && { caseId: id }), ...buildCursorQuery(cursor, '_id') })
      .sort({ _id: -1 })
      .limit(limit + 1)
      .lean();
    const { data, pagination } = processPaginatedResults(rows, limit, ['_id']);
    return { actions: data, pagination };
  }

  private async assertRestorable(quote: IQuote, session: ClientSession) {
    let current = quote;
    const seen = new Set<string>();
    for (let depth = 0; depth <= 20; depth++) {
      if (!current || current.deletionRequestedAt || seen.has(String(current._id))) break;
      seen.add(String(current._id));
      if (
        current.creator &&
        !(await this.users
          .exists({ _id: current.creator, isBanned: { $ne: true } })
          .session(session))
      )
        break;
      if (!current.isRequote) {
        if (!current.parentQuoteId) return;
        break;
      }
      if (!isObjectIdOrHexString(current.parentQuoteId)) break;
      current = await this.quotes
        .findOne({
          _id: current.parentQuoteId,
          isHiddenBySystem: { $ne: true },
          isHiddenByModerator: { $ne: true },
        })
        .session(session);
    }
    throw new ConflictException('Cannot restore content with unavailable creator or ancestry');
  }

  async decide(id: string, actor: string, { action, reason }: ModerationDecisionDto) {
    validId(id);
    if (typeof reason !== 'string' || !reason.trim() || reason.length > 2000) {
      throw new BadRequestException('A moderation reason of 1–2000 characters is required');
    }
    reason = reason.trim();
    const result = await this.cases.db.transaction(async session => {
      const owner = await this.users.updateOne(
        { _id: actor, isBanned: { $ne: true } },
        { $currentDate: { updatedAt: true } },
        { session }
      );
      if (!owner.matchedCount) throw new ForbiddenException('Owner account unavailable');
      const row = await this.getCase(id, session);
      const target = String(row.targetId);
      let quoteId: string | undefined;
      if (action === 'HIDE_QUOTE' || action === 'RESTORE_QUOTE') {
        if (row.targetType !== 'QUOTE')
          throw new BadRequestException('Action requires a quote case');
        const quote = await this.quotes
          .findById(target)
          .select('+isHiddenByModerator')
          .session(session);
        if (!quote) throw new NotFoundException('Quote not found');
        if (action === 'RESTORE_QUOTE') await this.assertRestorable(quote, session);
        await this.quotes.updateOne(
          { _id: target },
          {
            $set: {
              isHiddenByModerator: action === 'HIDE_QUOTE',
              ...(action === 'RESTORE_QUOTE' && { isHiddenBySystem: false }),
            },
          },
          { session }
        );
        quoteId = target;
      } else if (action === 'REMOVE_COMMENT') {
        if (row.targetType !== 'COMMENT')
          throw new BadRequestException('Action requires a comment case');
        quoteId = await this.comments.removeForModeration(target, session);
      } else if (action === 'SUSPEND_USER' || action === 'RESTORE_USER') {
        if (row.targetType !== 'USER') throw new BadRequestException('Action requires a user case');
        if (target === actor)
          throw new BadRequestException('Owner cannot suspend or restore their own account');
        const suspended = action === 'SUSPEND_USER';
        if (
          !(await this.users
            .exists({ _id: target, deletionRequestedAt: { $exists: false } })
            .session(session))
        )
          throw new NotFoundException('User not found');
        await this.users.updateOne(
          { _id: target, isBanned: { $ne: suspended } },
          {
            $set: { isBanned: suspended },
            ...(suspended && { $inc: { credentialVersion: 1 } }),
          },
          { session }
        );
      } else if (action !== 'DISMISS') {
        throw new BadRequestException('Invalid moderation action');
      }
      await this.cases.updateOne({ _id: id }, { $set: { status: 'RESOLVED' } }, { session });
      const [audit] = await this.actions.create(
        [{ actor, caseId: id, targetId: row.targetId, targetType: row.targetType, action, reason }],
        { session }
      );
      return { target, type: row.targetType, quoteId, audit };
    });
    if (result.quoteId) this.cache.emitQuoteUpdated(result.quoteId);
    if (result.type === 'USER' && action !== 'DISMISS') {
      this.cache.emitUserUpdated(result.target);
      getIO()
        ?.in('user:' + result.target)
        .disconnectSockets(true);
    }
    return { status: 'RESOLVED', action: result.audit };
  }
}
