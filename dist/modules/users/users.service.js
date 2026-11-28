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
exports.UsersService = void 0;
const safety_service_1 = require("../safety/safety.service");
const quote_viewer_service_1 = require("../quotes/quote-viewer.service");
const common_1 = require("@nestjs/common");
const mongoose_1 = require("@nestjs/mongoose");
const mongoose_2 = require("mongoose");
const fs_1 = require("fs");
const cursor_util_1 = require("../../shared/utils/cursor.util");
const user_cache_1 = require("../../infrastructure/cache/user.cache");
const cache_invalidation_service_1 = require("../../infrastructure/cache/cache-invalidation.service");
let UsersService = class UsersService {
    constructor(userModel, followModel, quoteModel, cloudinaryService, userCache, cacheInvalidation, safety, viewer) {
        this.userModel = userModel;
        this.followModel = followModel;
        this.quoteModel = quoteModel;
        this.cloudinaryService = cloudinaryService;
        this.userCache = userCache;
        this.cacheInvalidation = cacheInvalidation;
        this.safety = safety;
        this.viewer = viewer;
    }
    async findUserById(userId) {
        const user = await this.userModel.findById(userId).select('-password');
        if (!user) {
            throw new common_1.NotFoundException('User not found');
        }
        return user;
    }
    async getUserByUsername(username, viewerId) {
        const user = await this.userModel
            .findOne({ username })
            .select('username firstName lastName bio avatarUrl stats createdAt')
            .lean();
        if (!user)
            throw new common_1.NotFoundException('User not found');
        const targetId = String(user._id);
        const isBlocked = Boolean(viewerId && (await this.safety.isBlocked(viewerId, targetId)));
        const isFollowing = Boolean(viewerId &&
            !isBlocked &&
            (await this.followModel.exists({ follower: viewerId, following: targetId })));
        return { ...user, isBlocked, isFollowing };
    }
    async getUserByUserId(userId) {
        const user = await this.userModel.findById(userId).select('-password');
        if (!user) {
            throw new common_1.NotFoundException('User not found');
        }
        await this.userCache.warmUpUserCache(user._id.toString(), { profile: user });
        return user;
    }
    async getUserStats(userId) {
        const stats = await this.userCache.getUserStats(userId, async () => {
            const user = await this.userModel.findById(userId).select('stats').lean();
            if (!user) {
                throw new common_1.NotFoundException('User not found');
            }
            return user.stats;
        });
        return stats;
    }
    async updateUserProfile(userId, updateData) {
        const allowedUpdates = ['firstName', 'lastName', 'bio', 'avatarUrl'];
        const filteredData = {};
        Object.keys(updateData).forEach(key => {
            if (allowedUpdates.includes(key)) {
                filteredData[key] = updateData[key];
            }
        });
        if (updateData.username) {
            const existing = await this.userModel.findOne({
                username: updateData.username,
            });
            if (existing && existing._id.toString() !== userId) {
                throw new common_1.ConflictException('Username already taken');
            }
            filteredData.username = updateData.username;
        }
        const updatedUser = await this.userModel
            .findByIdAndUpdate(userId, { $set: filteredData }, {
            new: true,
            runValidators: true,
            select: '-password',
        })
            .lean();
        if (!updatedUser) {
            throw new common_1.NotFoundException('User not found');
        }
        this.cacheInvalidation.emitUserUpdated(userId);
        return updatedUser;
    }
    async updateUserAvatar(userId, avatarFile) {
        let newAvatarUrl;
        const filePath = avatarFile.path;
        const user = await this.userModel.findById(userId).select('avatarUrl');
        if (!user) {
            throw new common_1.NotFoundException('User not found.');
        }
        try {
            newAvatarUrl = await this.cloudinaryService.uploadImage(filePath);
            if (user.avatarUrl) {
                const oldPublicId = this.cloudinaryService.getPublicIdFromUrl(user.avatarUrl);
                if (oldPublicId) {
                    await this.cloudinaryService.deleteImage(oldPublicId);
                }
            }
            const updatedUser = await this.userModel.findByIdAndUpdate(userId, { $set: { avatarUrl: newAvatarUrl } }, { new: true, select: '-password' });
            await fs_1.promises.unlink(filePath);
            this.cacheInvalidation.emitUserUpdated(userId);
            return updatedUser;
        }
        catch (error) {
            if (filePath) {
                await fs_1.promises.unlink(filePath).catch(err => console.error('Cleanup error:', err));
            }
            if (error instanceof Error) {
                throw error;
            }
            throw Object.assign(new Error('An unexpected error occurred while updating user avatar'), {
                cause: error,
            });
        }
    }
    async getSuggestedUsers({ userId = null, limit = 8, }) {
        if (!userId) {
            return await this.userModel
                .find({})
                .sort({ 'stats.followerCount': -1, createdAt: -1 })
                .limit(limit)
                .select('username firstName lastName avatarUrl bio stats isBanned');
        }
        const blocked = await this.safety.blockedUserIds(userId);
        const loadSuggestions = async () => {
            const followed = await this.followModel.find({ follower: userId }).select('following').lean();
            const followedIds = followed.map(f => f.following);
            const suggestions = await this.followModel.aggregate([
                {
                    $match: {
                        follower: { $in: followedIds },
                    },
                },
                {
                    $group: {
                        _id: '$following',
                        mutualCount: { $sum: 1 },
                    },
                },
                {
                    $match: {
                        _id: { $nin: [...followedIds, ...blocked, new mongoose_2.Types.ObjectId(userId)] },
                    },
                },
                { $sort: { mutualCount: -1 } },
                { $limit: limit },
                {
                    $lookup: {
                        from: 'users',
                        localField: '_id',
                        foreignField: '_id',
                        as: 'user',
                    },
                },
                { $unwind: '$user' },
                {
                    $project: {
                        _id: '$user._id',
                        username: '$user.username',
                        firstName: '$user.firstName',
                        lastName: '$user.lastName',
                        avatar: '$user.avatarUrl',
                        mutualCount: 1,
                    },
                },
            ]);
            return suggestions;
        };
        return blocked.length
            ? loadSuggestions()
            : this.userCache.getSuggestedUsers(userId, loadSuggestions);
    }
    async toggleFollow(followerId, targetId) {
        if (!(0, mongoose_2.isObjectIdOrHexString)(targetId))
            throw new common_1.BadRequestException('Invalid user ID');
        targetId = targetId.toLowerCase();
        if (followerId === targetId)
            throw new common_1.BadRequestException('You cannot follow yourself.');
        const followed = await this.followModel.db.transaction(async (session) => {
            await this.safety.lockActiveUser(followerId, session);
            await this.safety.assertCanInteract(followerId, targetId, session);
            if (!(await this.userModel.exists({ _id: targetId }).session(session))) {
                throw new common_1.NotFoundException('User not found');
            }
            const filter = { follower: followerId, following: targetId };
            const existing = await this.followModel.deleteOne(filter, { session });
            if (!existing.deletedCount)
                await this.followModel.create([filter], { session });
            const delta = existing.deletedCount ? -1 : 1;
            await this.userModel.updateOne({ _id: followerId }, { $inc: { 'stats.followingCount': delta } }, { session });
            await this.userModel.updateOne({ _id: targetId }, { $inc: { 'stats.followerCount': delta } }, { session });
            return delta === 1;
        });
        this.cacheInvalidation.emitFollowToggled(followerId, targetId);
        return { followed, message: followed ? 'Followed successfully' : 'Unfollowed successfully' };
    }
    async getUserRequotes({ userId, viewerId, cursor = null, limit = 20, }) {
        if (!(0, mongoose_2.isObjectIdOrHexString)(userId))
            throw new common_1.BadRequestException('Invalid user ID');
        await this.safety.assertCanInteract(viewerId, userId);
        const query = {
            creator: userId,
            isRequote: true,
            isHiddenBySystem: false,
        };
        if (cursor) {
            Object.assign(query, (0, cursor_util_1.buildCursorQuery)(cursor, '_id', -1));
        }
        const quotes = await this.quoteModel
            .find(query)
            .sort({ _id: -1 })
            .limit(limit + 1)
            .lean();
        const { data, pagination } = (0, cursor_util_1.processPaginatedResults)(quotes, limit, ['_id']);
        return {
            quotes: await this.viewer.serialize(data, viewerId),
            pagination: { cursor: pagination.cursor, hasMore: pagination.hasMore },
        };
    }
    async getFollowers({ userId, currentUserId, cursor = null, limit = 20, }) {
        const query = { following: userId };
        if (cursor) {
            Object.assign(query, (0, cursor_util_1.buildCursorQuery)(cursor, '_id', -1));
        }
        const follows = await this.followModel
            .find(query)
            .sort({ _id: -1 })
            .limit(limit + 1)
            .populate('follower', 'username firstName lastName avatarUrl bio stats')
            .lean();
        const { data, pagination } = (0, cursor_util_1.processPaginatedResults)(follows, limit, ['_id']);
        const followerList = data.map(follow => follow.follower);
        const followerIds = followerList.map(follower => String(follower._id));
        const followingStatus = currentUserId
            ? await this.followModel
                .find({
                follower: currentUserId,
                following: { $in: followerIds },
            })
                .select('following')
                .lean()
            : [];
        const followingSet = new Set(followingStatus.map(follow => String(follow.following)));
        return {
            users: followerList.map(user => ({
                ...user.toObject?.(),
                isFollowing: followingSet.has(user._id.toString()),
            })),
            pagination,
        };
    }
    async getFollowing({ userId, currentUserId, cursor = null, limit = 20, }) {
        const query = { follower: userId };
        if (cursor) {
            Object.assign(query, (0, cursor_util_1.buildCursorQuery)(cursor, '_id', -1));
        }
        const follows = await this.followModel
            .find(query)
            .sort({ _id: -1 })
            .limit(limit + 1)
            .populate('following', 'username firstName lastName avatarUrl bio stats')
            .lean();
        const { data, pagination } = (0, cursor_util_1.processPaginatedResults)(follows, limit, ['_id']);
        const followingList = data.map(follow => follow.following);
        const followingIds = followingList.map(following => String(following._id));
        const followedByStatus = currentUserId
            ? await this.followModel
                .find({
                follower: { $in: followingIds },
                following: currentUserId,
            })
                .select('follower')
                .lean()
            : [];
        const followedBySet = new Set(followedByStatus.map(follow => String(follow.follower)));
        return {
            following: followingList.map(user => ({
                ...user.toObject?.(),
                followsYou: followedBySet.has(user._id.toString()),
            })),
            pagination,
        };
    }
};
exports.UsersService = UsersService;
exports.UsersService = UsersService = __decorate([
    (0, common_1.Injectable)(),
    __param(0, (0, mongoose_1.InjectModel)('User')),
    __param(1, (0, mongoose_1.InjectModel)('Follow')),
    __param(2, (0, mongoose_1.InjectModel)('Quote')),
    __param(3, (0, common_1.Inject)('CLOUDINARY_SERVICE')),
    __metadata("design:paramtypes", [mongoose_2.Model,
        mongoose_2.Model,
        mongoose_2.Model, Object, user_cache_1.UserCacheService,
        cache_invalidation_service_1.CacheInvalidationService,
        safety_service_1.SafetyService,
        quote_viewer_service_1.QuoteViewerService])
], UsersService);
//# sourceMappingURL=users.service.js.map