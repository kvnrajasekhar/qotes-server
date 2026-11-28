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
exports.FeedsService = void 0;
const common_1 = require("@nestjs/common");
const mongoose_1 = require("@nestjs/mongoose");
const mongoose_2 = require("mongoose");
const safety_service_1 = require("../safety/safety.service");
const quote_viewer_service_1 = require("../quotes/quote-viewer.service");
const cursor_util_1 = require("../../shared/utils/cursor.util");
let FeedsService = class FeedsService {
    constructor(quoteModel, followModel, safety, viewer, preferenceModel) {
        this.quoteModel = quoteModel;
        this.followModel = followModel;
        this.safety = safety;
        this.viewer = viewer;
        this.preferenceModel = preferenceModel;
    }
    async getGlobalFeed({ userId, cursor = null, limit = 10, }) {
        const query = { isHiddenBySystem: { $ne: true } };
        if (userId) {
            const [blockedUserIds, preferences] = await Promise.all([
                this.safety.blockedUserIds(userId),
                this.preferenceModel.find({ userId }).lean(),
            ]);
            const excludedQuoteIds = preferences
                .filter(p => p.type === 'QUOTE')
                .map(p => new mongoose_2.Types.ObjectId(p.targetId));
            const excludedAuthors = preferences
                .filter(p => p.type === 'AUTHOR')
                .map(p => new mongoose_2.Types.ObjectId(p.targetId));
            const excludedTags = preferences.filter(p => p.type === 'TAG').map(p => p.targetId);
            const finalExcludedCreators = [
                ...new Set([
                    ...blockedUserIds.map(id => id.toString()),
                    ...excludedAuthors.map(id => id.toString()),
                ]),
            ].map(id => new mongoose_2.Types.ObjectId(id));
            if (excludedQuoteIds.length)
                query._id = { $nin: excludedQuoteIds };
            if (finalExcludedCreators.length)
                query.creator = { $nin: finalExcludedCreators };
            if (excludedTags.length)
                query.hashtags = { $nin: excludedTags };
        }
        if (cursor) {
            Object.assign(query, this.cursorQuery(cursor));
        }
        const quotes = await this.quoteModel
            .find(query)
            .sort({ createdAt: -1, _id: -1 })
            .limit(limit + 1)
            .populate('creator', 'username firstName lastName avatarUrl')
            .lean();
        const { data, pagination } = (0, cursor_util_1.processPaginatedResults)(quotes, limit, ['createdAt', '_id']);
        return {
            quotes: await this.viewer.serialize(data, userId),
            pagination: { cursor: pagination.cursor, hasMore: pagination.hasMore },
        };
    }
    async getFollowingFeed({ userId, cursor = null, limit = 10, }) {
        const follows = (await this.followModel
            .find({ follower: userId })
            .select('following')
            .lean());
        let followedUserIds = follows.map(f => f.following);
        if (!followedUserIds.length) {
            return { quotes: [], pagination: { cursor: null, hasMore: false } };
        }
        const blockedIds = new Set((await this.safety.blockedUserIds(userId)).map(String));
        followedUserIds = followedUserIds.filter(id => !blockedIds.has(id.toString()));
        const preferences = await this.preferenceModel.find({ userId }).lean();
        const excludedQuoteIds = preferences
            .filter(p => p.type === 'QUOTE')
            .map(p => new mongoose_2.Types.ObjectId(p.targetId));
        const excludedTags = preferences.filter(p => p.type === 'TAG').map(p => p.targetId);
        const query = {
            creator: { $in: followedUserIds },
            isHiddenBySystem: { $ne: true },
        };
        if (excludedQuoteIds.length)
            query._id = { $nin: excludedQuoteIds };
        if (excludedTags.length)
            query.hashtags = { $nin: excludedTags };
        if (cursor) {
            Object.assign(query, this.cursorQuery(cursor));
        }
        const quotes = await this.quoteModel
            .find(query)
            .sort({ createdAt: -1, _id: -1 })
            .limit(limit + 1)
            .populate('creator', 'username firstName lastName avatarUrl')
            .lean();
        const { data, pagination } = (0, cursor_util_1.processPaginatedResults)(quotes, limit, ['createdAt', '_id']);
        return {
            quotes: await this.viewer.serialize(data, userId),
            pagination: { cursor: pagination.cursor, hasMore: pagination.hasMore },
        };
    }
    async getUserQuotes({ targetUserId, viewerId = null, cursor = null, limit = 10, }) {
        if (!(0, mongoose_2.isObjectIdOrHexString)(targetUserId))
            throw new common_1.BadRequestException('Invalid user ID');
        if (viewerId && (await this.safety.isBlocked(viewerId, targetUserId))) {
            return { quotes: [], pagination: { cursor: null, hasMore: false }, isBlocked: true };
        }
        const query = {
            creator: new mongoose_2.Types.ObjectId(targetUserId),
            isHiddenBySystem: { $ne: true },
        };
        if (cursor) {
            Object.assign(query, this.cursorQuery(cursor));
        }
        const quotes = await this.quoteModel
            .find(query)
            .sort({ createdAt: -1, _id: -1 })
            .limit(limit + 1)
            .populate('creator', 'username firstName lastName avatarUrl')
            .lean();
        const { data, pagination } = (0, cursor_util_1.processPaginatedResults)(quotes, limit, ['createdAt', '_id']);
        return {
            quotes: await this.viewer.serialize(data, viewerId),
            pagination: { cursor: pagination.cursor, hasMore: pagination.hasMore },
        };
    }
    async getDiscoverFeed({ userId, cursor = null, limit = 10, }) {
        const query = { isHiddenBySystem: { $ne: true } };
        if (userId) {
            const [follows, blockedUserIds, preferences] = await Promise.all([
                this.followModel.find({ follower: userId }).select('following').lean(),
                this.safety.blockedUserIds(userId),
                this.preferenceModel.find({ userId }).lean(),
            ]);
            const followedUserIds = follows.map(f => f.following.toString());
            const excludedAuthors = preferences
                .filter(p => p.type === 'AUTHOR')
                .map(p => p.targetId.toString());
            const excludedQuoteIds = preferences
                .filter(p => p.type === 'QUOTE')
                .map(p => new mongoose_2.Types.ObjectId(p.targetId));
            const excludedTags = preferences.filter(p => p.type === 'TAG').map(p => p.targetId);
            const excludedCreators = [
                ...new Set([
                    userId.toString(),
                    ...followedUserIds,
                    ...blockedUserIds.map(String),
                    ...excludedAuthors,
                ]),
            ].map(id => new mongoose_2.Types.ObjectId(id));
            query.creator = { $nin: excludedCreators };
            if (excludedQuoteIds.length)
                query._id = { $nin: excludedQuoteIds };
            if (excludedTags.length)
                query.hashtags = { $nin: excludedTags };
        }
        if (cursor) {
            Object.assign(query, this.cursorQuery(cursor));
        }
        const quotes = await this.quoteModel
            .find(query)
            .sort({ createdAt: -1, _id: -1 })
            .limit(limit + 1)
            .populate('creator', 'username firstName lastName avatarUrl')
            .lean();
        const { data, pagination } = (0, cursor_util_1.processPaginatedResults)(quotes, limit, ['createdAt', '_id']);
        return {
            quotes: await this.viewer.serialize(data, userId),
            pagination: { cursor: pagination.cursor, hasMore: pagination.hasMore },
        };
    }
    cursorQuery(cursor) {
        try {
            const { createdAt, _id } = (0, cursor_util_1.decodeCursor)(cursor);
            if (typeof createdAt !== 'string' || Number.isNaN(Date.parse(createdAt))) {
                throw new Error('Invalid cursor timestamp');
            }
            if (_id === undefined)
                return { createdAt: { $lt: createdAt } };
            if (!(0, mongoose_2.isObjectIdOrHexString)(_id))
                throw new Error('Invalid cursor quote ID');
            return (0, cursor_util_1.buildCompoundCursorQuery)(cursor, ['createdAt', '_id'], [-1, -1]);
        }
        catch (cause) {
            throw new common_1.BadRequestException('Invalid feed cursor', { cause });
        }
    }
};
exports.FeedsService = FeedsService;
exports.FeedsService = FeedsService = __decorate([
    (0, common_1.Injectable)(),
    __param(0, (0, mongoose_1.InjectModel)('Quote')),
    __param(1, (0, mongoose_1.InjectModel)('Follow')),
    __param(4, (0, mongoose_1.InjectModel)('UserContentPreference')),
    __metadata("design:paramtypes", [mongoose_2.Model,
        mongoose_2.Model,
        safety_service_1.SafetyService,
        quote_viewer_service_1.QuoteViewerService,
        mongoose_2.Model])
], FeedsService);
//# sourceMappingURL=feeds.service.js.map