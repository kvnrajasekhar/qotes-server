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
exports.SafetyService = void 0;
const common_1 = require("@nestjs/common");
const mongoose_1 = require("@nestjs/mongoose");
const mongoose_2 = require("mongoose");
const cache_invalidation_service_1 = require("../../infrastructure/cache/cache-invalidation.service");
let SafetyService = class SafetyService {
    constructor(blockModel, reportModel, userModel, quoteModel, followModel, reportStatsModel, cacheInvalidation) {
        this.blockModel = blockModel;
        this.reportModel = reportModel;
        this.userModel = userModel;
        this.quoteModel = quoteModel;
        this.followModel = followModel;
        this.reportStatsModel = reportStatsModel;
        this.cacheInvalidation = cacheInvalidation;
    }
    async lockActiveUser(userId, session) {
        const user = await this.userModel.updateOne({ _id: userId, isBanned: { $ne: true } }, { $currentDate: { updatedAt: true } }, { session, timestamps: false });
        if (!user.matchedCount)
            throw new common_1.UnauthorizedException('User account is unavailable');
    }
    async blockedUserIds(userId, session) {
        const blocks = await this.blockModel
            .find({
            $or: [{ blocker: userId }, { blocked: userId }],
        })
            .session(session ?? null)
            .lean();
        return blocks.map(block => (String(block.blocker) === userId ? block.blocked : block.blocker));
    }
    async isBlocked(userId, targetId, session) {
        return Boolean(await this.blockModel
            .exists({
            $or: [
                { blocker: userId, blocked: targetId },
                { blocker: targetId, blocked: userId },
            ],
        })
            .session(session ?? null));
    }
    async assertCanInteract(userId, targetId, session) {
        if (targetId && userId !== targetId && (await this.isBlocked(userId, targetId, session))) {
            throw new common_1.ForbiddenException('Interaction blocked');
        }
    }
    async setBlock(blocker, targetId, blocked) {
        if (!(0, mongoose_2.isObjectIdOrHexString)(targetId))
            throw new common_1.BadRequestException('Invalid user ID');
        targetId = targetId.toLowerCase();
        if (blocker === targetId)
            throw new common_1.BadRequestException('Users cannot block themselves');
        const filter = { blocker, blocked: targetId };
        if (!blocked) {
            await this.blockModel.deleteOne(filter);
        }
        else {
            await this.blockModel.db.transaction(async (session) => {
                await this.lockActiveUser(blocker, session);
                if (!(await this.userModel.exists({ _id: targetId }).session(session))) {
                    throw new common_1.NotFoundException('User not found');
                }
                const outgoing = await this.followModel.deleteOne({ follower: blocker, following: targetId }, { session });
                const incoming = await this.followModel.deleteOne({ follower: targetId, following: blocker }, { session });
                await this.userModel.updateOne({ _id: blocker }, {
                    $inc: {
                        'stats.followingCount': -outgoing.deletedCount,
                        'stats.followerCount': -incoming.deletedCount,
                    },
                }, { session });
                await this.userModel.updateOne({ _id: targetId }, {
                    $inc: {
                        'stats.followingCount': -incoming.deletedCount,
                        'stats.followerCount': -outgoing.deletedCount,
                    },
                }, { session });
                await this.blockModel.updateOne(filter, { $setOnInsert: filter }, { upsert: true, session });
            });
        }
        this.cacheInvalidation.emitFollowToggled(blocker, targetId);
        this.cacheInvalidation.emitFollowToggled(targetId, blocker);
        return { blocked };
    }
    async report(reporterId, body) {
        const { username, targetType, targetId, reason, details, } = body ?? {};
        const legacy = typeof username === 'string' && targetType === undefined && targetId === undefined;
        if ((!legacy &&
            (username !== undefined ||
                (targetType !== 'quote' && targetType !== 'user') ||
                typeof targetId !== 'string' ||
                !(0, mongoose_2.isObjectIdOrHexString)(targetId))) ||
            ((!legacy || reason !== undefined) &&
                (typeof reason !== 'string' || !reason.trim() || reason.length > 500)) ||
            (details !== undefined && (typeof details !== 'string' || details.length > 2000)) ||
            (legacy && (!username.trim() || username.length > 100)))
            throw new common_1.BadRequestException('Invalid report target, reason, or details');
        const type = targetType === 'quote' ? 'QUOTE' : 'USER';
        try {
            return await this.reportModel.db.transaction(async (session) => {
                await this.lockActiveUser(reporterId, session);
                const targetQuery = type === 'QUOTE'
                    ? this.quoteModel.exists({ _id: targetId })
                    : this.userModel.exists(legacy ? { username: username.trim() } : { _id: targetId });
                const target = await targetQuery.session(session);
                if (!target)
                    throw new common_1.NotFoundException('Report target not found');
                const [report] = await this.reportModel.create([
                    {
                        reporterId,
                        targetId: target._id,
                        targetType: type,
                        reason: reason?.trim(),
                        details: details?.trim(),
                    },
                ], { session });
                const stats = await this.reportStatsModel.findOneAndUpdate({ targetId: target._id }, {
                    targetType: type,
                    $inc: { totalReports: 1 },
                    lastReportedAt: new Date(),
                    status: 'PENDING',
                }, { upsert: true, new: true, session });
                if (type === 'QUOTE' && stats.totalReports >= 10) {
                    await this.quoteModel.updateOne({ _id: target._id }, { isHiddenBySystem: true }, { session });
                }
                return { reportId: report._id, status: stats.status };
            });
        }
        catch (error) {
            if (error?.code === 11000 && error?.keyPattern?.reporterId) {
                throw new common_1.ConflictException('Already reported');
            }
            throw error;
        }
    }
};
exports.SafetyService = SafetyService;
exports.SafetyService = SafetyService = __decorate([
    (0, common_1.Injectable)(),
    __param(0, (0, mongoose_1.InjectModel)('Block')),
    __param(1, (0, mongoose_1.InjectModel)('Report')),
    __param(2, (0, mongoose_1.InjectModel)('User')),
    __param(3, (0, mongoose_1.InjectModel)('Quote')),
    __param(4, (0, mongoose_1.InjectModel)('Follow')),
    __param(5, (0, mongoose_1.InjectModel)('ReportStats')),
    __metadata("design:paramtypes", [mongoose_2.Model,
        mongoose_2.Model,
        mongoose_2.Model,
        mongoose_2.Model,
        mongoose_2.Model,
        mongoose_2.Model,
        cache_invalidation_service_1.CacheInvalidationService])
], SafetyService);
//# sourceMappingURL=safety.service.js.map