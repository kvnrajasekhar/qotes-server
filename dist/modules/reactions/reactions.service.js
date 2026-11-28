"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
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
exports.ReactionsService = void 0;
const safety_service_1 = require("../safety/safety.service");
const common_1 = require("@nestjs/common");
const mongoose_1 = require("@nestjs/mongoose");
const mongoose_2 = require("mongoose");
const reaction_model_1 = __importStar(require("../../models/reaction.model"));
const quote_model_1 = __importDefault(require("../../models/quote.model"));
const cursor_util_1 = require("../../shared/utils/cursor.util");
const isReactionType = (value) => reaction_model_1.REACTION_TYPES.some(reactionType => reactionType === value);
let ReactionsService = class ReactionsService {
    constructor(reactionModel, quoteModel, safety) {
        this.reactionModel = reactionModel;
        this.quoteModel = quoteModel;
        this.safety = safety;
    }
    async toggleReaction(userId, quoteId, type) {
        if (!mongoose_2.Types.ObjectId.isValid(userId)) {
            throw new common_1.BadRequestException('Invalid user ID');
        }
        const userObjectId = new mongoose_2.Types.ObjectId(userId);
        const quoteObjectId = this.toObjectId(quoteId, 'quote ID');
        if (!isReactionType(type)) {
            throw new common_1.BadRequestException('Invalid reaction type');
        }
        const session = await this.reactionModel.startSession();
        let action;
        let oldType;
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
                    throw new common_1.NotFoundException('Quote not found');
                }
                await this.safety.assertCanInteract(userId, quote.creator?.toString(), session);
                const existingReaction = await this.reactionModel
                    .findOne({ quote: quoteObjectId, user: userObjectId })
                    .session(session);
                let nextAction;
                if (!existingReaction) {
                    await this.reactionModel.create([{ quote: quoteObjectId, user: userObjectId, type }], {
                        session,
                    });
                    nextAction = 'added';
                }
                else if (existingReaction.type === type) {
                    await this.reactionModel.deleteOne({
                        _id: existingReaction._id,
                        quote: quoteObjectId,
                        user: userObjectId,
                    }, { session });
                    oldType = existingReaction.type;
                    nextAction = 'removed';
                }
                else {
                    await this.reactionModel.updateOne({
                        _id: existingReaction._id,
                        quote: quoteObjectId,
                        user: userObjectId,
                    }, { $set: { type } }, { session });
                    oldType = existingReaction.type;
                    nextAction = 'updated';
                }
                const increments = this.getCounterIncrements(nextAction, type, oldType);
                const quoteUpdate = await this.quoteModel.updateOne({ _id: quoteObjectId }, { $inc: increments }, { session });
                if (quoteUpdate.matchedCount === 0) {
                    throw new common_1.NotFoundException('Quote not found');
                }
                action = nextAction;
            });
        }
        finally {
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
    async getReactionBreakdown(quoteId, viewerId) {
        const quoteObjectId = this.toObjectId(quoteId, 'quote ID');
        await this.ensureQuoteExists(quoteObjectId, viewerId);
        const breakdown = {
            insightful: 0,
            empowering: 0,
            resonant: 0,
            artistic: 0,
            clap: 0,
        };
        const counts = await this.reactionModel.aggregate([
            { $match: { quote: quoteObjectId, type: { $in: reaction_model_1.REACTION_TYPES } } },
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
    async getReactionUsers({ quoteId, type, cursor, limit = 20, viewerId, }) {
        const quoteObjectId = this.toObjectId(quoteId, 'quote ID');
        await this.ensureQuoteExists(quoteObjectId, viewerId);
        if (type && !isReactionType(type)) {
            throw new common_1.BadRequestException('Invalid reaction type');
        }
        const baseQuery = {
            quote: quoteObjectId,
            type: { $in: reaction_model_1.REACTION_TYPES },
        };
        if (viewerId)
            baseQuery.user = { $nin: await this.safety.blockedUserIds(viewerId) };
        if (type) {
            baseQuery.type = type;
        }
        const query = { ...baseQuery };
        if (cursor) {
            let decodedCursor;
            try {
                decodedCursor = (0, cursor_util_1.decodeCursor)(cursor);
            }
            catch {
                throw new common_1.BadRequestException('Invalid reaction cursor');
            }
            if (typeof decodedCursor.createdAt !== 'string' ||
                Number.isNaN(Date.parse(decodedCursor.createdAt)) ||
                typeof decodedCursor._id !== 'string' ||
                !mongoose_2.Types.ObjectId.isValid(decodedCursor._id)) {
                throw new common_1.BadRequestException('Invalid reaction cursor');
            }
            const cursorDate = new Date(decodedCursor.createdAt);
            const cursorId = new mongoose_2.Types.ObjectId(decodedCursor._id);
            query.$or = [
                { createdAt: { $lt: cursorDate } },
                { createdAt: cursorDate, _id: { $lt: cursorId } },
            ];
        }
        const [reactions, total] = await Promise.all([
            this.reactionModel.aggregate([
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
        const { data, pagination } = (0, cursor_util_1.processPaginatedResults)(reactions, limit, ['createdAt', '_id']);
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
    getCounterIncrements(action, type, oldType) {
        const increments = {};
        if (action === 'added') {
            increments[`reactions.${type}`] = 1;
        }
        else if (action === 'removed') {
            increments[`reactions.${oldType}`] = -1;
        }
        else {
            if (oldType && isReactionType(oldType))
                increments[`reactions.${oldType}`] = -1;
            increments[`reactions.${type}`] = 1;
        }
        return increments;
    }
    async ensureQuoteExists(quoteId, viewerId) {
        const blocked = viewerId ? await this.safety.blockedUserIds(viewerId) : [];
        const quote = await this.quoteModel.exists({
            _id: quoteId,
            isHiddenBySystem: { $ne: true },
            creator: { $nin: blocked },
        });
        if (!quote)
            throw new common_1.NotFoundException('Quote not found');
    }
    toObjectId(value, label) {
        if (!mongoose_2.Types.ObjectId.isValid(value)) {
            throw new common_1.BadRequestException(`Invalid ${label}`);
        }
        return new mongoose_2.Types.ObjectId(value);
    }
};
exports.ReactionsService = ReactionsService;
exports.ReactionsService = ReactionsService = __decorate([
    (0, common_1.Injectable)(),
    __param(0, (0, mongoose_1.InjectModel)(reaction_model_1.default.modelName)),
    __param(1, (0, mongoose_1.InjectModel)(quote_model_1.default.modelName)),
    __metadata("design:paramtypes", [mongoose_2.Model,
        mongoose_2.Model,
        safety_service_1.SafetyService])
], ReactionsService);
//# sourceMappingURL=reactions.service.js.map