import { VISIBLE_QUOTE } from '../quotes/quote-visibility';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isObjectIdOrHexString, Model, PipelineStage, Types } from 'mongoose';
import Collection, { ICollection } from '../../models/collections.model';
import CollectionItem, { ICollectionItem } from '../../models/collectionItem.model';
import Quote, { IQuote } from '../../models/quote.model';
import { decodeCursor, processPaginatedResults } from '../../shared/utils/cursor.util';
import { CacheInvalidationService } from '../../infrastructure/cache/cache-invalidation.service';
import { QuoteViewerService } from '../quotes/quote-viewer.service';
import { SafetyService } from '../safety/safety.service';

@Injectable()
export class CollectionsService {
  constructor(
    @InjectModel(Collection.modelName) private readonly collections: Model<ICollection>,
    @InjectModel(CollectionItem.modelName) private readonly items: Model<ICollectionItem>,
    @InjectModel(Quote.modelName) private readonly quotes: Model<IQuote>,
    private readonly viewer: QuoteViewerService,
    private readonly safety: SafetyService,
    private readonly cacheInvalidation: CacheInvalidationService
  ) {}

  private async getDefault(owner: string) {
    const filter = { owner, isDefault: true };
    const existing = await this.collections.findOne(filter).lean();
    if (existing?.isPrivate && existing.name === 'Bookmarks') return existing;

    return this.collections.db.transaction(async session => {
      await this.safety.lockActiveUser(owner, session);
      return this.collections
        .findOneAndUpdate(
          filter,
          { $set: { name: 'Bookmarks', isPrivate: true } },
          { upsert: true, new: true, session }
        )
        .lean();
    });
  }

  private async resolveCollection(owner: string, id: string) {
    if (id === 'default') return this.getDefault(owner);
    if (!isObjectIdOrHexString(id)) throw new BadRequestException('Invalid collection ID');
    const collection = await this.collections.findOne({ _id: id, owner }).lean();
    if (!collection) throw new NotFoundException('Collection not found');
    return collection;
  }

  async getUserCollections(owner: string) {
    await this.getDefault(owner);
    const collections = await this.collections
      .find({ owner })
      .select('name description isPrivate isDefault createdAt')
      .sort({ isDefault: -1, createdAt: -1 })
      .lean();
    const counts = await this.items.aggregate<{ _id: Types.ObjectId; count: number }>([
      { $match: { collectionId: { $in: collections.map(collection => collection._id) } } },
      { $group: { _id: '$collectionId', count: { $sum: 1 } } },
    ]);
    const itemCounts = new Map(counts.map(row => [String(row._id), row.count]));
    return {
      collections: collections.map(collection => ({
        ...collection,
        itemCount: itemCounts.get(String(collection._id)) ?? 0,
      })),
      total: collections.length,
    };
  }

  async getItems(owner: string, id: string, cursor?: string, limit = 20) {
    const match: PipelineStage.Match['$match'] = {};
    if (cursor !== undefined) {
      try {
        const decoded = decodeCursor(cursor);
        if (
          typeof decoded.addedAt !== 'string' ||
          Number.isNaN(Date.parse(decoded.addedAt)) ||
          typeof decoded._id !== 'string' ||
          !isObjectIdOrHexString(decoded._id)
        ) {
          throw new Error('Invalid cursor data');
        }
        const addedAt = new Date(decoded.addedAt);
        match.$or = [
          { addedAt: { $lt: addedAt } },
          { addedAt, _id: { $lt: new Types.ObjectId(decoded._id) } },
        ];
      } catch (error) {
        throw new BadRequestException('Invalid collection cursor', { cause: error });
      }
    }

    const collection = await this.resolveCollection(owner, id);
    const blocked = await this.safety.unavailableUserIds(owner);
    match.collectionId = collection._id;
    const rows = await this.items.aggregate<{ _id: Types.ObjectId; addedAt: Date; quote: IQuote }>([
      { $match: match },
      { $sort: { addedAt: -1, _id: -1 } },
      {
        $lookup: {
          from: this.quotes.collection.name,
          localField: 'quoteId',
          foreignField: '_id',
          as: 'quote',
        },
      },
      { $unwind: '$quote' },
      {
        $match: {
          'quote.isHiddenBySystem': { $ne: true },
          'quote.isHiddenByModerator': { $ne: true },
          'quote.deletionRequestedAt': { $exists: false },
          'quote.creator': { $nin: blocked },
        },
      },
      { $limit: limit + 1 },
    ]);
    const { data, pagination } = processPaginatedResults(rows, limit, ['addedAt', '_id']);
    const quotes = await this.quotes.populate(
      data.map(row => row.quote),
      {
        path: 'creator',
        select: 'username firstName lastName avatarUrl',
      }
    );
    return {
      items: await this.viewer.serialize(quotes, owner),
      pagination: { cursor: pagination.cursor, hasMore: pagination.hasMore },
    };
  }

  async addItem(owner: string, id: string, quoteId: string) {
    if (!isObjectIdOrHexString(quoteId)) throw new BadRequestException('Invalid quote ID');
    const { _id: collectionId } = await this.resolveCollection(owner, id);
    try {
      const item = await this.items.db.transaction(async session => {
        await this.safety.lockActiveUser(owner, session);
        const quote = await this.quotes
          .findOne({
            _id: quoteId,
            ...VISIBLE_QUOTE,
            creator: { $nin: await this.safety.unavailableUserIds(owner, session) },
          })
          .select('creator')
          .session(session)
          .lean();
        if (!quote) throw new NotFoundException('Quote not found');
        await this.safety.assertQuoteAvailable(quoteId, session);
        await this.safety.assertCanInteract(owner, quote.creator?.toString(), session);

        const [created] = await this.items.create([{ collectionId, quoteId }], { session });
        await this.quotes.updateOne({ _id: quoteId }, { $inc: { saves: 1 } }, { session });
        return created;
      });
      this.cacheInvalidation.emitCollectionUpdated(String(collectionId), owner);
      this.cacheInvalidation.emitQuoteUpdated(quoteId);
      return { collectionId, quoteId, addedAt: item.addedAt };
    } catch (error) {
      if (error?.code === 11000) throw new ConflictException('Quote already saved');
      throw error;
    }
  }

  async removeItem(owner: string, id: string, quoteId: string) {
    if (!isObjectIdOrHexString(quoteId)) throw new BadRequestException('Invalid quote ID');
    const { _id: collectionId } = await this.resolveCollection(owner, id);
    await this.items.db.transaction(async session => {
      const result = await this.items.deleteOne({ collectionId, quoteId }, { session });
      if (!result.deletedCount) throw new NotFoundException('Saved quote not found');
      await this.quotes.updateOne(
        { _id: quoteId, saves: { $gt: 0 } },
        { $inc: { saves: -1 } },
        { session }
      );
    });
    this.cacheInvalidation.emitCollectionUpdated(String(collectionId), owner);
    this.cacheInvalidation.emitQuoteUpdated(quoteId);
    return { collectionId, quoteId };
  }
}
