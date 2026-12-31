import { Inject, Injectable, NotFoundException, ForbiddenException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { ClientSession, Connection, FilterQuery, Types } from 'mongoose';
import { IDeletionJob } from '../../models/deletionJob.model';
import { IQuote } from '../../models/quote.model';
import { IUser } from '../../models/user.model';
import { ICollection } from '../../models/collections.model';
import { CloudinaryService } from '../../infrastructure/media/cloudinary.service';
import { CacheInvalidationService } from '../../infrastructure/cache/cache-invalidation.service';
import { getIO } from '../notifications/notification.socket';
import { REACTION_TYPES } from '../../models/reaction.model';

export const DELETION_BATCH = 50;

@Injectable()
export class DeletionService {
  constructor(
    @InjectConnection() private readonly db: Connection,
    @Inject('CLOUDINARY_SERVICE') private readonly media: CloudinaryService,
    private readonly cache: CacheInvalidationService
  ) {}

  private jobs() {
    return this.db.model<IDeletionJob>('DeletionJob');
  }

  private async enqueue(
    kind: IDeletionJob['kind'],
    targetId: unknown,
    session: ClientSession,
    avatarUrl?: string
  ) {
    await this.jobs().updateOne(
      { kind, targetId },
      {
        $setOnInsert: {
          kind,
          targetId,
          phase: 0,
          dueAt: new Date(),
          ...(avatarUrl && { avatarUrl }),
        },
      },
      { upsert: true, session }
    );
  }

  private async markQuote(id: unknown, session: ClientSession, changes?: Set<string>) {
    const quote = await this.db
      .model<IQuote>('Quote')
      .findOneAndUpdate(
        { _id: id, deletionMode: { $ne: 'REMOVE' } },
        {
          $set: { deletionMode: 'REMOVE', deletionRequestedAt: new Date(), isHiddenBySystem: true },
        },
        { session, new: true }
      )
      .lean();
    if (!quote) return;
    if (quote.creator)
      await this.decrement('User', quote.creator, 'stats.quoteCount', session, changes);
    if (quote.parentQuoteId)
      await this.decrement('Quote', quote.parentQuoteId, 'requotes', session, changes);
    await this.enqueue('QUOTE', id, session);
    changes?.add('Quote:' + id);
  }

  async requestQuote(id: string, creator: string) {
    const changes = new Set<string>();
    const result = await this.db.transaction(async session => {
      const active = await this.db
        .model('User')
        .updateOne(
          { _id: creator, isBanned: { $ne: true } },
          { $currentDate: { updatedAt: true } },
          { session }
        );
      if (!active.matchedCount) throw new ForbiddenException('Account unavailable');
      const quote = await this.db.model<IQuote>('Quote').findById(id).session(session).lean();
      if (!quote) throw new NotFoundException('Quote not found');
      if (String(quote.creator) !== creator)
        throw new ForbiddenException('Cannot delete another user’s quote');
      await this.markQuote(id, session, changes);
      return { _id: id, deletionPending: true };
    });
    for (const key of changes) {
      const [model, changedId] = key.split(':');
      if (model === 'Quote') this.cache.emitQuoteUpdated(changedId);
      if (model === 'User') this.cache.emitUserUpdated(changedId);
    }
    this.cache.emitQuoteDeleted(id, creator);
    return result;
  }

  async requestAccount(userId: string) {
    await this.db.transaction(async session => {
      const user = await this.db
        .model<IUser>('User')
        .findOneAndUpdate(
          { _id: userId, deletionRequestedAt: { $exists: false } },
          {
            $set: { isBanned: true, deletionRequestedAt: new Date() },
            $inc: { credentialVersion: 1 },
          },
          { session, new: true }
        )
        .select('avatarUrl')
        .lean();
      if (!user) throw new NotFoundException('User not found');
      if (this.db.models?.PushToken) {
        await this.db.model('PushToken').deleteMany({ user: userId }, { session });
      }
      await this.enqueue('USER', userId, session, user.avatarUrl);
    });
    this.cache.emitUserDeleted(userId);
    getIO()
      ?.in('user:' + userId)
      .disconnectSockets(true);
  }

  private async decrement(
    model: string,
    id: unknown,
    field: string,
    session: ClientSession,
    changes?: Set<string>
  ) {
    await this.db
      .model(model)
      .updateOne({ _id: id, [field]: { $gt: 0 } }, { $inc: { [field]: -1 } }, { session });
    changes?.add(model + ':' + id);
  }

  // Selection, dependent counters, deletion and checkpoint always commit together.
  private async drain(
    model: string,
    filter: FilterQuery<unknown>,
    session: ClientSession,
    before?: (row: Record<string, unknown>) => Promise<void>
  ) {
    const rows = await this.db
      .model(model)
      .find(filter)
      .limit(DELETION_BATCH)
      .session(session)
      .lean();
    for (const row of rows) if (before) await before(row);
    if (rows.length)
      await this.db
        .model(model)
        .deleteMany({ _id: { $in: rows.map(row => row._id) } }, { session });
    return rows.length === 0;
  }

  private async children(job: IDeletionJob, session: ClientSession) {
    const rows = await this.db
      .model('Quote')
      .find({ parentQuoteId: job.targetId, ...(job.cursor && { _id: { $gt: job.cursor } }) })
      .sort({ _id: 1 })
      .limit(DELETION_BATCH)
      .select('_id')
      .session(session)
      .lean();
    for (const row of rows) {
      // An existing physical-deletion job takes precedence over retaining an echo.
      await this.db.model('Quote').updateOne(
        { _id: row._id, deletionMode: { $ne: 'REMOVE' } },
        {
          $set: {
            deletionMode: 'RETAIN',
            isHiddenBySystem: true,
            deletionRequestedAt: new Date(),
          },
        },
        { session }
      );
      await this.enqueue('ECHO', row._id, session);
    }
    if (rows.length)
      await this.jobs().updateOne(
        { _id: job._id },
        { $set: { cursor: rows[rows.length - 1]._id } },
        { session }
      );
    return !rows.length;
  }

  private noticeFilter(id: Types.ObjectId) {
    return {
      $or: [
        { referenceId: id },
        { 'metadata.quoteId': { $in: [id, String(id)] } },
        { 'metadata.originalQuoteId': { $in: [id, String(id)] } },
      ],
    };
  }

  private async echoCommentNotices(job: IDeletionJob, session: ClientSession) {
    const comments = await this.db
      .model('Comment')
      .find({ quote: job.targetId, ...(job.cursor && { _id: { $gt: job.cursor } }) })
      .sort({ _id: 1 })
      .limit(DELETION_BATCH)
      .select('_id')
      .session(session)
      .lean();
    if (!comments.length) return true;
    if (
      await this.drain(
        'Notification',
        { referenceType: 'Comment', referenceId: { $in: comments.map(row => row._id) } },
        session
      )
    ) {
      await this.jobs().updateOne(
        { _id: job._id },
        { $set: { cursor: comments[comments.length - 1]._id } },
        { session }
      );
    }
    return false;
  }

  private async quoteStep(job: IDeletionJob, session: ClientSession) {
    const id = job.targetId;
    const stages = [
      () => this.children(job, session),
      () => this.drain('Notification', this.noticeFilter(id), session),
      () =>
        this.drain('Comment', { quote: id }, session, async row => {
          await this.enqueue('COMMENT', row._id, session);
        }),
      () => this.drain('Reaction', { quote: id }, session),
      () => this.drain('ReactionToggle', { quote: id }, session),
      () => this.drain('CollectionItem', { quoteId: id }, session),
      () => this.drain('UserContentPreference', { type: 'QUOTE', targetId: String(id) }, session),
      () => this.drain('Report', { targetId: id }, session),
      () => this.drain('ReportStats', { targetId: id }, session),
    ];
    if (job.kind === 'ECHO') {
      if (job.phase === 0) return this.children(job, session);
      if (job.phase === 1) return this.drain('Notification', this.noticeFilter(id), session);
      return this.echoCommentNotices(job, session);
    }
    if (job.phase < stages.length) return stages[job.phase]();
    await this.db
      .model('Quote')
      .deleteOne({ _id: id, deletionRequestedAt: { $exists: true } }, { session });
    return true;
  }

  private async userStep(job: IDeletionJob, session: ClientSession, changes: Set<string>) {
    const id = job.targetId;
    const stages = [
      async () => {
        const rows = await this.db
          .model('Quote')
          .find({ creator: id, deletionMode: { $ne: 'REMOVE' } })
          .limit(DELETION_BATCH)
          .select('_id')
          .session(session)
          .lean();
        for (const row of rows) await this.markQuote(row._id, session, changes);
        return !rows.length;
      },
      () =>
        this.drain('Follow', { $or: [{ follower: id }, { following: id }] }, session, async row => {
          if (String(row.follower) !== String(id))
            await this.decrement('User', row.follower, 'stats.followingCount', session, changes);
          if (String(row.following) !== String(id))
            await this.decrement('User', row.following, 'stats.followerCount', session, changes);
        }),
      async () => {
        const collection = await this.db
          .model<ICollection>('Collection')
          .findOne({ owner: id })
          .session(session)
          .lean();
        if (!collection) return true;
        const empty = await this.drain(
          'CollectionItem',
          { collectionId: collection._id },
          session,
          async row => {
            await this.decrement('Quote', row.quoteId, 'saves', session, changes);
          }
        );
        if (empty)
          await this.db.model('Collection').deleteOne({ _id: collection._id }, { session });
        return false;
      },
      () =>
        this.drain('Reaction', { user: id }, session, async row => {
          if (REACTION_TYPES.includes(row.type as never))
            await this.decrement('Quote', row.quote, 'reactions.' + row.type, session, changes);
        }),
      async () => {
        const rows = await this.db
          .model('Comment')
          .find({ author: id })
          .limit(DELETION_BATCH)
          .session(session)
          .lean();
        for (const row of rows) {
          if (!row.isDeleted) {
            await this.decrement('Quote', row.quote, 'commentsCount', session, changes);
            if (row.parentComment)
              await this.decrement('Comment', row.parentComment, 'repliesCount', session, changes);
          }
          await this.db.model('Comment').updateOne(
            { _id: row._id },
            {
              $set: { author: null, text: '', isDeleted: true, deletedAt: new Date() },
              $unset: { requestKey: 1, requestHash: 1, requestResponse: 1 },
            },
            { session }
          );
          await this.enqueue('COMMENT', row._id, session);
        }
        return !rows.length;
      },
      () =>
        this.drain(
          'Notification',
          { $or: [{ sender: id }, { recipient: id }, { referenceId: id }] },
          session
        ),
      () => this.drain('Block', { $or: [{ blocker: id }, { blocked: id }] }, session),
      () =>
        this.drain(
          'UserContentPreference',
          { $or: [{ userId: id }, { type: 'AUTHOR', targetId: String(id) }] },
          session
        ),
      () =>
        this.drain('Report', { reporterId: id }, session, async row => {
          await this.db
            .model('ReportStats')
            .updateOne(
              { targetId: row.targetId, totalReports: { $gt: 0 } },
              { $inc: { totalReports: -1 } },
              { session }
            );
        }),
      () => this.drain('Report', { targetId: id }, session),
      () => this.drain('ReportStats', { targetId: id }, session),
      () => this.drain('ReactionToggle', { user: id }, session),
      () => this.drain('Token', { userId: id }, session),
      async () => {
        const rows = await this.db
          .model('Comment')
          .find({ likes: id })
          .limit(DELETION_BATCH)
          .select('_id')
          .session(session)
          .lean();
        if (rows.length)
          await this.db
            .model('Comment')
            .updateMany(
              { _id: { $in: rows.map(row => row._id) } },
              { $pull: { likes: id } },
              { session }
            );
        return !rows.length;
      },
      // Keep the banned tombstone until all authored quotes have been physically removed.
      async () => !(await this.db.model('Quote').exists({ creator: id }).session(session)),
    ];
    if (job.phase < stages.length) return stages[job.phase]();
    await this.db
      .model('User')
      .deleteOne({ _id: id, deletionRequestedAt: { $exists: true } }, { session });
    return true;
  }

  async processNext() {
    const job = await this.jobs()
      .findOne({ completedAt: { $exists: false }, dueAt: { $lte: new Date() } })
      .sort({ dueAt: 1, _id: 1 })
      .lean();
    if (!job) return false;
    const changes = new Set<string>();
    try {
      if (job.avatarUrl && job.kind === 'USER' && job.phase >= 15) {
        const publicId =
          this.media.getPublicIdFromUrl(job.avatarUrl) ??
          this.media.getPublicIdFromUrl(job.avatarUrl, 'quotes-app/avatars');
        if (publicId) {
          let timer: ReturnType<typeof setTimeout>;
          try {
            await Promise.race([
              this.media.deleteImage(publicId),
              new Promise<never>((_resolve, reject) => {
                timer = setTimeout(() => reject(new Error('Avatar cleanup timed out')), 10000);
              }),
            ]);
          } finally {
            clearTimeout(timer);
          }
        }
        await this.jobs().updateOne({ _id: job._id }, { $unset: { avatarUrl: 1 } });
      }
      await this.db.transaction(async session => {
        const current = await this.jobs()
          .findOneAndUpdate(
            { _id: job._id, completedAt: { $exists: false } },
            { $inc: { attempts: 1 } },
            { session, new: true }
          )
          .lean();
        if (!current) return;
        let advance: boolean;
        let last: number;
        if (current.kind === 'USER') {
          advance = await this.userStep(current, session, changes);
          last = 15;
        } else if (current.kind === 'COMMENT') {
          const stages = ['Notification', 'Report', 'ReportStats'];
          advance =
            current.phase < stages.length
              ? await this.drain(
                  stages[current.phase],
                  current.phase === 0
                    ? { referenceType: 'Comment', referenceId: current.targetId }
                    : { targetId: current.targetId },
                  session
                )
              : true;
          last = 2;
        } else {
          advance = await this.quoteStep(current, session);
          last = current.kind === 'ECHO' ? 2 : 9;
        }
        await this.jobs().updateOne(
          { _id: current._id },
          advance && current.phase >= last
            ? { $set: { completedAt: new Date() }, $unset: { avatarUrl: 1, cursor: 1 } }
            : {
                ...(advance && { $inc: { phase: 1 }, $unset: { cursor: 1 } }),
                $set: { dueAt: new Date(Date.now() + 100) },
              },
          { session }
        );
      });
      for (const key of changes) {
        const [model, id] = key.split(':');
        if (model === 'Quote') this.cache.emitQuoteUpdated(id);
        if (model === 'User') this.cache.emitUserUpdated(id);
      }
      return true;
    } catch (error) {
      await this.jobs().updateOne(
        { _id: job._id, completedAt: { $exists: false } },
        {
          $set: { dueAt: new Date(Date.now() + 30000), lastFailureAt: new Date() },
          $inc: { failedAttempts: 1 },
        }
      );
      throw error;
    }
  }
}
