"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
var __param = (this && this.__param) || function (paramIndex, decorator) {
    return function (target, key) { decorator(target, key, paramIndex); }
};
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.CollectionsService = void 0;
const common_1 = require("@nestjs/common");
const mongoose_1 = require("@nestjs/mongoose");
const mongoose_2 = require("mongoose");
const collections_model_1 = __importDefault(require("../../models/collections.model"));
const collectionItem_model_1 = __importDefault(require("../../models/collectionItem.model"));
const quote_model_1 = __importDefault(require("../../models/quote.model"));
const cursor_util_1 = require("../../shared/utils/cursor.util");
const cache_invalidation_service_1 = require("../../infrastructure/cache/cache-invalidation.service");
const quote_viewer_service_1 = require("../quotes/quote-viewer.service");
const safety_service_1 = require("../safety/safety.service");
let CollectionsService = class CollectionsService {
    constructor(collections, items, quotes, viewer, safety, cacheInvalidation) {
        this.collections = collections;
        this.items = items;
        this.quotes = quotes;
        this.viewer = viewer;
        this.safety = safety;
        this.cacheInvalidation = cacheInvalidation;
    }
    async getDefault(owner) {
        const filter = { owner, isDefault: true };
        const existing = await this.collections.findOne(filter).lean();
        if (existing?.isPrivate && existing.name === 'Bookmarks')
            return existing;
        return this.collections.db.transaction(async (session) => {
            await this.safety.lockActiveUser(owner, session);
            return this.collections
                .findOneAndUpdate(filter, { $set: { name: 'Bookmarks', isPrivate: true } }, { upsert: true, new: true, session })
                .lean();
        });
    }
    async resolveCollection(owner, id) {
        if (id === 'default')
            return this.getDefault(owner);
        if (!(0, mongoose_2.isObjectIdOrHexString)(id))
            throw new common_1.BadRequestException('Invalid collection ID');
        const collection = await this.collections.findOne({ _id: id, owner }).lean();
        if (!collection)
            throw new common_1.NotFoundException('Collection not found');
        return collection;
    }
    async getUserCollections(owner) {
        await this.getDefault(owner);
        const collections = await this.collections
            .find({ owner })
            .select('name description isPrivate isDefault createdAt')
            .sort({ isDefault: -1, createdAt: -1 })
            .lean();
        const counts = await this.items.aggregate([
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
    async getItems(owner, id, cursor, rawLimit) {
        const limit = rawLimit === undefined ? 20 : Number(rawLimit);
        if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
            throw new common_1.BadRequestException('Limit must be an integer between 1 and 100');
        }
        const match = {};
        if (cursor !== undefined) {
            try {
                const decoded = (0, cursor_util_1.decodeCursor)(cursor);
                if (typeof decoded.addedAt !== 'string' ||
                    Number.isNaN(Date.parse(decoded.addedAt)) ||
                    typeof decoded._id !== 'string' ||
                    !(0, mongoose_2.isObjectIdOrHexString)(decoded._id)) {
                    throw new Error('Invalid cursor data');
                }
                const addedAt = new Date(decoded.addedAt);
                match.$or = [
                    { addedAt: { $lt: addedAt } },
                    { addedAt, _id: { $lt: new mongoose_2.Types.ObjectId(decoded._id) } },
                ];
            }
            catch (error) {
                throw new common_1.BadRequestException('Invalid collection cursor', { cause: error });
            }
        }
        const collection = await this.resolveCollection(owner, id);
        const blocked = await this.safety.blockedUserIds(owner);
        match.collectionId = collection._id;
        const rows = await this.items.aggregate([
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
            { $match: { 'quote.isHiddenBySystem': { $ne: true }, 'quote.creator': { $nin: blocked } } },
            { $limit: limit + 1 },
        ]);
        const { data, pagination } = (0, cursor_util_1.processPaginatedResults)(rows, limit, ['addedAt', '_id']);
        const quotes = await this.quotes.populate(data.map(row => row.quote), {
            path: 'creator',
            select: 'username firstName lastName avatarUrl',
        });
        return {
            items: await this.viewer.serialize(quotes, owner),
            pagination: { cursor: pagination.cursor, hasMore: pagination.hasMore },
        };
    }
    async addItem(owner, id, quoteId) {
        if (!(0, mongoose_2.isObjectIdOrHexString)(quoteId))
            throw new common_1.BadRequestException('Invalid quote ID');
        const { _id: collectionId } = await this.resolveCollection(owner, id);
        try {
            const item = await this.items.db.transaction(async (session) => {
                await this.safety.lockActiveUser(owner, session);
                const quote = await this.quotes
                    .findOne({ _id: quoteId, isHiddenBySystem: { $ne: true } })
                    .select('creator')
                    .session(session)
                    .lean();
                if (!quote)
                    throw new common_1.NotFoundException('Quote not found');
                await this.safety.assertCanInteract(owner, quote.creator?.toString(), session);
                const [created] = await this.items.create([{ collectionId, quoteId }], { session });
                await this.quotes.updateOne({ _id: quoteId }, { $inc: { saves: 1 } }, { session });
                return created;
            });
            this.cacheInvalidation.emitCollectionUpdated(String(collectionId), owner);
            this.cacheInvalidation.emitQuoteUpdated(quoteId);
            return { collectionId, quoteId, addedAt: item.addedAt };
        }
        catch (error) {
            if (error?.code === 11000)
                throw new common_1.ConflictException('Quote already saved');
            throw error;
        }
    }
    async removeItem(owner, id, quoteId) {
        if (!(0, mongoose_2.isObjectIdOrHexString)(quoteId))
            throw new common_1.BadRequestException('Invalid quote ID');
        const { _id: collectionId } = await this.resolveCollection(owner, id);
        await this.items.db.transaction(async (session) => {
            const result = await this.items.deleteOne({ collectionId, quoteId }, { session });
            if (!result.deletedCount)
                throw new common_1.NotFoundException('Saved quote not found');
            await this.quotes.updateOne({ _id: quoteId, saves: { $gt: 0 } }, { $inc: { saves: -1 } }, { session });
        });
        this.cacheInvalidation.emitCollectionUpdated(String(collectionId), owner);
        this.cacheInvalidation.emitQuoteUpdated(quoteId);
        return { collectionId, quoteId };
    }
};
exports.CollectionsService = CollectionsService;
exports.CollectionsService = CollectionsService = __decorate([
    (0, common_1.Injectable)(),
    __param(0, (0, mongoose_1.InjectModel)(collections_model_1.default.modelName)),
    __param(1, (0, mongoose_1.InjectModel)(collectionItem_model_1.default.modelName)),
    __param(2, (0, mongoose_1.InjectModel)(quote_model_1.default.modelName)),
    __metadata("design:paramtypes", [mongoose_2.Model,
        mongoose_2.Model,
        mongoose_2.Model,
        quote_viewer_service_1.QuoteViewerService,
        safety_service_1.SafetyService,
        cache_invalidation_service_1.CacheInvalidationService])
], CollectionsService);
//# sourceMappingURL=collections.service.js.map