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
Object.defineProperty(exports, "__esModule", { value: true });
exports.QuotesService = void 0;
const common_1 = require("@nestjs/common");
const mongoose_1 = require("@nestjs/mongoose");
const mongoose_2 = require("mongoose");
const safety_service_1 = require("../safety/safety.service");
const quote_viewer_service_1 = require("./quote-viewer.service");
const notifications_service_1 = require("../notifications/notifications.service");
const notification_constants_1 = require("../notifications/notification.constants");
const cursor_util_1 = require("../../shared/utils/cursor.util");
const quote_cache_1 = require("../../infrastructure/cache/quote.cache");
const cache_invalidation_service_1 = require("../../infrastructure/cache/cache-invalidation.service");
const NOTIFICATIONS_ENABLED = process.env.NOTIFICATIONS_ENABLED === 'true';
let QuotesService = class QuotesService {
    constructor(quoteModel, userModel, notificationsService, quoteCache, cacheInvalidation, safety, viewer) {
        this.quoteModel = quoteModel;
        this.userModel = userModel;
        this.notificationsService = notificationsService;
        this.quoteCache = quoteCache;
        this.cacheInvalidation = cacheInvalidation;
        this.safety = safety;
        this.viewer = viewer;
    }
    async createQuote({ text, author, category, hashtags = [], taggedUsers = [], creator, isRequote = false, parentQuoteId = null, isHiddenBySystem = false, }) {
        const savedQuote = await this.quoteModel.db.transaction(async (session) => {
            await this.safety.lockActiveUser(creator, session);
            if (taggedUsers.length) {
                const blocked = new Set((await this.safety.blockedUserIds(creator, session)).map(String));
                if (taggedUsers.some(id => blocked.has(String(id).toLowerCase()))) {
                    throw new common_1.ForbiddenException('Interaction blocked');
                }
            }
            if (isRequote) {
                if (!(0, mongoose_2.isObjectIdOrHexString)(parentQuoteId)) {
                    throw new common_1.BadRequestException('parentQuoteId is required for requote');
                }
                const parentQuote = await this.quoteModel
                    .findOne({
                    _id: parentQuoteId,
                    isHiddenBySystem: { $ne: true },
                })
                    .session(session);
                if (!parentQuote) {
                    throw new common_1.NotFoundException('Parent quote not found or hidden');
                }
                await this.safety.assertCanInteract(creator, parentQuote.creator?.toString(), session);
                const alreadyRequoted = await this.quoteModel
                    .exists({
                    creator,
                    parentQuoteId,
                })
                    .session(session);
                if (alreadyRequoted) {
                    throw new common_1.BadRequestException('Already requoted');
                }
            }
            const [quote] = await this.quoteModel.create([
                {
                    text,
                    author: author || 'Anonymous',
                    category: category || '',
                    hashtags: hashtags || [],
                    taggedUsers,
                    creator,
                    isRequote,
                    parentQuoteId,
                    isHiddenBySystem,
                },
            ], { session });
            if (isRequote) {
                await this.quoteModel.updateOne({ _id: parentQuoteId }, { $inc: { requotes: 1 } }, { session });
            }
            return quote;
        });
        if (isRequote && NOTIFICATIONS_ENABLED) {
            void process.nextTick(async () => {
                try {
                    const parentQuote = await this.quoteModel
                        .findById(parentQuoteId)
                        .select('creator text author')
                        .lean();
                    const requoter = await this.userModel.findById(creator).lean();
                    if (parentQuote?.creator && requoter && parentQuote.creator.toString() !== creator) {
                        await this.notificationsService.createNotification({
                            recipient: parentQuote.creator.toString(),
                            sender: creator,
                            type: notification_constants_1.NOTIFICATION_TYPES.REQUOTE_QUOTE,
                            message: `${requoter.username || 'Someone'} requoted your quote`,
                            referenceId: savedQuote._id.toString(),
                            referenceType: notification_constants_1.REFERENCE_TYPES.QUOTE,
                            metadata: {
                                originalQuoteId: parentQuoteId,
                                originalQuoteText: parentQuote.text,
                                originalQuoteAuthor: parentQuote.author,
                                senderName: requoter.username,
                            },
                        });
                    }
                }
                catch (error) {
                    console.error('Failed to create requote notification:', error);
                }
            });
        }
        await this.quoteCache.warmUpQuoteCache(savedQuote);
        this.cacheInvalidation.emitQuoteCreated(savedQuote._id.toString(), creator);
        return savedQuote;
    }
    async getQuoteById(id, viewerId) {
        if (!(0, mongoose_2.isObjectIdOrHexString)(id))
            throw new common_1.BadRequestException('Invalid quote ID');
        const blocked = await this.safety.blockedUserIds(viewerId);
        const quote = await this.quoteModel
            .findOne({
            _id: id,
            isHiddenBySystem: { $ne: true },
            creator: { $nin: blocked },
        })
            .populate('creator', 'username firstName lastName avatarUrl')
            .lean();
        if (!quote)
            throw new common_1.NotFoundException('Quote not found');
        const [result] = await this.viewer.serialize([quote], viewerId);
        return result;
    }
    async getAllQuotes(viewerId) {
        const blocked = await this.safety.blockedUserIds(viewerId);
        const quotes = await this.quoteModel
            .find({
            isHiddenBySystem: { $ne: true },
            creator: { $nin: blocked },
        })
            .lean();
        return this.viewer.serialize(quotes, viewerId);
    }
    async updateQuote(id, creator, updateData) {
        const editable = ['text', 'author', 'category', 'hashtags'];
        const changes = Object.fromEntries(Object.entries(updateData ?? {}).filter(([key]) => editable.includes(key)));
        const updatedQuote = await this.quoteModel.findOneAndUpdate({ _id: id, creator }, { $set: changes }, { new: true, runValidators: true });
        if (updatedQuote) {
            this.cacheInvalidation.emitQuoteUpdated(id);
            await this.quoteCache.warmUpQuoteCache(updatedQuote);
        }
        return updatedQuote;
    }
    async deleteQuote(id, creator) {
        const quote = await this.quoteModel.findOneAndDelete({ _id: id, creator });
        if (quote) {
            this.cacheInvalidation.emitQuoteDeleted(id, quote.creator?.toString() || '');
            return quote;
        }
        return null;
    }
    async getQuotesByUser({ userId, cursor = null, limit = 20, }) {
        const query = { creator: userId };
        if (cursor) {
            Object.assign(query, (0, cursor_util_1.buildCursorQuery)(cursor, 'createdAt', -1));
        }
        const quotes = await this.quoteModel
            .find(query)
            .sort({ createdAt: -1 })
            .limit(limit + 1)
            .lean();
        const { data, pagination } = (0, cursor_util_1.processPaginatedResults)(quotes, limit, ['createdAt']);
        return {
            quotes: await this.viewer.serialize(data, userId),
            pagination: { cursor: pagination.cursor, hasMore: pagination.hasMore },
        };
    }
    async likeQuote(quoteId, _userId) {
        const quote = await this.quoteModel.findById(quoteId);
        if (!quote) {
            return null;
        }
        await this.quoteModel.findByIdAndUpdate(quoteId, { $inc: { likes: 1 } });
        const updatedQuote = await this.quoteModel.findById(quoteId);
        return { likeCount: updatedQuote?.likes || 0 };
    }
};
exports.QuotesService = QuotesService;
exports.QuotesService = QuotesService = __decorate([
    (0, common_1.Injectable)(),
    __param(0, (0, mongoose_1.InjectModel)('Quote')),
    __param(1, (0, mongoose_1.InjectModel)('User')),
    __metadata("design:paramtypes", [mongoose_2.Model,
        mongoose_2.Model,
        notifications_service_1.NotificationsService,
        quote_cache_1.QuoteCacheService,
        cache_invalidation_service_1.CacheInvalidationService,
        safety_service_1.SafetyService,
        quote_viewer_service_1.QuoteViewerService])
], QuotesService);
//# sourceMappingURL=quotes.service.js.map