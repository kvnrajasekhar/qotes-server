import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
import { randomUUID } from 'crypto';
import { createConnection, Connection, Types } from 'mongoose';
import { DeletionService } from './deletion.service';
import { deletionVisible } from '../quotes/deletion-visibility';
import { DeletionJobSchema, IDeletionJob } from '../../models/deletionJob.model';
import { UserSchema, IUser } from '../../models/user.model';
import { QuoteSchema, IQuote } from '../../models/quote.model';
import { ReactionSchema } from '../../models/reaction.model';
import { ReactionToggleSchema } from '../../models/reactionToggle.model';
import { CommentSchema } from '../../models/comment.model';
import { NotificationSchema } from '../../models/notification.model';
import { CollectionItemSchema } from '../../models/collectionItem.model';
import { userContentPreferenceSchema } from '../../models/userContentPreference.model';
import { reportSchema } from '../../models/report.model';
import { reportStatsSchema } from '../../models/reportStats.model';
import { FollowSchema } from '../../models/follow.model';
import { CollectionSchema } from '../../models/collections.model';
import { UserBlockSchema } from '../../models/block.model';
import { tokenSchema } from '../../models/token.model';
import { ReactionsService } from '../reactions/reactions.service';
import { SafetyService } from '../safety/safety.service';

jest.mock('../../infrastructure/cache/cache-invalidation.service', () => ({ CacheInvalidationService: class {} }));
jest.mock('../notifications/notification.socket', () => ({ getIO: () => undefined }));
const suite = process.env.TEST_MONGO_URI ? describe : describe.skip;
suite('MongoDB deletion transactions and restart', () => {
  let db: Connection;
  const database = 'qotes_deletion_test_' + randomUUID().replace(/-/g, '');
  const owner = new Types.ObjectId(), root = new Types.ObjectId(), child = new Types.ObjectId();
  const oldFlag = process.env.NOTIFICATIONS_ENABLED;
  const cache = { emitUserDeleted: () => {}, emitQuoteDeleted: () => {}, emitUserUpdated: () => {}, emitQuoteUpdated: () => {} };
  const worker = () => new DeletionService(db, {} as never, cache as never);
  beforeAll(async () => {
    db = await createConnection(process.env.TEST_MONGO_URI!, { dbName: database, autoIndex: false, autoCreate: false, serverSelectionTimeoutMS: 5000 }).asPromise();
    const schemas = { DeletionJob: DeletionJobSchema, User: UserSchema, Quote: QuoteSchema, Reaction: ReactionSchema, ReactionToggle: ReactionToggleSchema, Comment: CommentSchema, Notification: NotificationSchema, CollectionItem: CollectionItemSchema, UserContentPreference: userContentPreferenceSchema, Report: reportSchema, ReportStats: reportStatsSchema, Follow: FollowSchema, Collection: CollectionSchema, Block: UserBlockSchema, Token: tokenSchema };
    const models = Object.entries(schemas).map(([name, schema]) => db.model(name, schema));
    await Promise.all(models.map(model => model.createCollection()));
    await Promise.all(models.map(model => model.createIndexes()));
    await db.model('User').collection.insertOne({ _id: owner, username: 'fixture', stats: { quoteCount: 1 }, isBanned: false });
    await db.model('Quote').collection.insertMany([{ _id: root, creator: owner, text: 'Fixture original', reactions: { clap: 120 } }, { _id: child, parentQuoteId: root, isRequote: true, text: 'Echo' }]);
    await db.model('Reaction').collection.insertMany(Array.from({ length: 120 }, () => ({ _id: new Types.ObjectId(), quote: root, user: new Types.ObjectId(), type: 'clap' })));
  }, 180000);
  afterAll(async () => {
    if (oldFlag === undefined) delete process.env.NOTIFICATIONS_ENABLED; else process.env.NOTIFICATIONS_ENABLED = oldFlag;
    try { if (db?.name === database && /^qotes_deletion_test_[a-f0-9]{32}$/.test(database)) await db.dropDatabase(); }
    finally { await db?.close(); }
  });
  async function step(service = worker()) {
    const jobs = db.model<IDeletionJob>('DeletionJob');
    const next = await jobs.findOne({ completedAt: { $exists: false } }).sort({ dueAt: 1, _id: 1 }).lean();
    if (!next) return false;
    await jobs.updateOne({ _id: next._id }, { $set: { dueAt: new Date(0) } });
    return service.processNext();
  }
  it('returns transactional counters under contention without a reaction aggregate', async () => {
    process.env.NOTIFICATIONS_ENABLED = 'false';
    const actors = Array.from({ length: 5 }, () => new Types.ObjectId());
    await db.model('User').collection.insertMany(actors.map(_id => ({ _id, username: 'fixture_' + _id, email: _id + '@fixture.test', isBanned: false })));
    const safety = new SafetyService(db.model('Block'), db.model('Report'), db.model('User'), db.model('Quote'), db.model('Follow'), db.model('ReportStats'), cache as never);
    const reactions = new ReactionsService(db.model('Reaction'), db.model('Quote'), db.model('ReactionToggle'), safety, cache as never);
    const aggregate = jest.spyOn(db.model('Reaction'), 'aggregate');
    try {
      const results = await Promise.all(actors.map(actor => reactions.toggleReaction(String(actor), String(root), 'clap', 'concurrent-' + actor)));
      expect(results.every(result => Number(result.total) >= 121 && Number(result.total) <= 125)).toBe(true);
      expect((await db.model('Quote').collection.findOne({ _id: root }))?.reactions.clap).toBe(125);
      expect(aggregate).not.toHaveBeenCalled();
    } finally { aggregate.mockRestore(); }
  }, 60000);
  it('serializes concurrent acceptance, decrements once and immediately hides dependent echoes', async () => {
    await Promise.all([worker().requestQuote(String(root), String(owner)), worker().requestQuote(String(root), String(owner))]);
    expect(await db.model('DeletionJob').countDocuments({ kind: 'QUOTE' })).toBe(1);
    expect((await db.model<IUser>('User').findById(owner).lean())?.stats.quoteCount).toBe(0);
    const echo = await db.model<IQuote>('Quote').findById(child).lean();
    expect(await deletionVisible(db, [echo!])).toEqual([]);
  }, 30000);
  it('rolls back a failed real batch and finishes with a fresh service without repeating counters', async () => {
    for (let n = 0; n < 60; n++) {
      const job = await db.model<IDeletionJob>('DeletionJob').findOne({ kind: 'QUOTE', targetId: root }).lean();
      if (job?.phase === 3) break;
      await step();
    }
    await db.model('DeletionJob').updateOne({ kind: 'QUOTE', targetId: root }, { $set: { dueAt: new Date(0) } });
    const model = db.model('Reaction'); const original = model.deleteMany.bind(model);
    const failure = jest.spyOn(model, 'deleteMany').mockImplementationOnce((async (...args: Parameters<typeof original>) => { await original(...args); throw Error('fail after delete'); }) as never);
    try { await expect(step()).rejects.toThrow('fail after delete'); }
    finally { failure.mockRestore(); }
    expect(await model.countDocuments({ quote: root })).toBe(125);
    const restarted = worker();
    for (let n = 0; n < 100 && await step(restarted); n++) { /* drain the isolated fixture */ }
    expect(await model.countDocuments({ quote: root })).toBe(0);
    expect(await db.model('Quote').exists({ _id: root })).toBeNull();
    expect((await db.model<IQuote>('Quote').findById(child).lean())?.isHiddenBySystem).toBe(true);
    expect(await db.model('DeletionJob').countDocuments({ completedAt: { $exists: false } })).toBe(0);
  }, 60000);
});
