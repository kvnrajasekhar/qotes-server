import { INotification } from '../../models/notification.model';
import { writeActivity, publishActivity } from '../notifications/activity.util';
import { SafetyService } from '../safety/safety.service';
import { QuoteViewerService } from '../quotes/quote-viewer.service';
import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
  Inject,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { FilterQuery, isObjectIdOrHexString, Model, Types } from 'mongoose';
import { promises as fs } from 'fs';

import { IUser } from '../../models/user.model';
import { IFollow } from '../../models/follow.model';
import { IQuote } from '../../models/quote.model';
import { buildCursorQuery, processPaginatedResults } from '../../shared/utils/cursor.util';
import { CloudinaryService } from '../../infrastructure/media/cloudinary.service';
import { UserCacheService } from '../../infrastructure/cache/user.cache';
import { CacheInvalidationService } from '../../infrastructure/cache/cache-invalidation.service';
import type { PreferencesUpdateDto, ProfileUpdateDto } from './users.dto';

function preferenceArrays(preferences?: IUser['preferences']) {
  return {
    categories: preferences?.categories ?? [],
    hashtags: preferences?.hashtags ?? [],
    authors: preferences?.authors ?? [],
  };
}

@Injectable()
export class UsersService {
  constructor(
    @InjectModel('User') private readonly userModel: Model<IUser>,
    @InjectModel('Follow') private readonly followModel: Model<IFollow>,
    @InjectModel('Quote') private readonly quoteModel: Model<IQuote>,
    @Inject('CLOUDINARY_SERVICE') private readonly cloudinaryService: CloudinaryService,
    private readonly userCache: UserCacheService,
    private readonly cacheInvalidation: CacheInvalidationService,
    private readonly safety: SafetyService,
    private readonly viewer: QuoteViewerService
  ) {}

  async findUserById(userId: string) {
    const user = await this.userModel.findById(userId).select('-password');
    if (!user) {
      throw new NotFoundException('User not found');
    }
    return user;
  }

  async getPreferences(userId: string) {
    const user = await this.userModel.findById(userId).select('preferences').lean();
    if (!user) throw new NotFoundException('User not found');
    return preferenceArrays(user.preferences);
  }

  async updatePreferences(userId: string, input: PreferencesUpdateDto) {
    const fields = ['categories', 'hashtags', 'authors'] as const;
    if (!fields.some(field => input[field] !== undefined)) {
      throw new BadRequestException('At least one preference array is required');
    }
    const changes = Object.fromEntries(
      fields
        .filter(field => input[field] !== undefined)
        .map(field => [`preferences.${field}`, input[field]])
    );
    const user = await this.userModel
      .findByIdAndUpdate(userId, { $set: changes }, { new: true, runValidators: true })
      .select('preferences')
      .lean();
    if (!user) throw new NotFoundException('User not found');
    return preferenceArrays(user.preferences);
  }

  async getUserByUsername(username: string, viewerId?: string) {
    const user = await this.userModel
      .findOne({ username, isBanned: { $ne: true } })
      .select('username firstName lastName bio avatarUrl stats createdAt')
      .lean();
    if (!user) throw new NotFoundException('User not found');

    const targetId = String(user._id);
    const isBlocked = Boolean(viewerId && (await this.safety.isBlocked(viewerId, targetId)));
    const isFollowing = Boolean(
      viewerId &&
      !isBlocked &&
      (await this.followModel.exists({ follower: viewerId, following: targetId }))
    );
    return { ...user, isBlocked, isFollowing };
  }

  async getUserByUserId(userId: string) {
    const user = await this.userModel.findById(userId).select('-password');
    if (!user) {
      throw new NotFoundException('User not found');
    }

    // Cache user profile
    await this.userCache.warmUpUserCache(user._id.toString(), { profile: user });

    return user;
  }

  async getUserStats(userId: string) {
    const stats = await this.userCache.getUserStats(userId, async () => {
      const user = await this.userModel.findById(userId).select('stats').lean();
      if (!user) {
        throw new NotFoundException('User not found');
      }
      return user.stats;
    });

    return stats;
  }

  async updateUserProfile(userId: string, { firstName, lastName, bio, email }: ProfileUpdateDto) {
    const updatedUser = await this.userModel
      .findByIdAndUpdate(
        userId,
        { $set: { firstName, lastName, bio, email } },
        {
          new: true,
          runValidators: true,
          select: '-password',
        }
      )
      .lean()
      .catch(error => {
        if (error?.code === 11000 && error?.keyPattern?.email) {
          throw new ConflictException('Email already in use');
        }
        throw error;
      });

    if (!updatedUser) {
      throw new NotFoundException('User not found');
    }

    // Invalidate user cache after update
    this.cacheInvalidation.emitUserUpdated(userId);

    return updatedUser;
  }

  async updateUserAvatar(userId: string, avatarFile: Express.Multer.File) {
    let newAvatarUrl: string;
    const filePath = avatarFile.path;

    const user = await this.userModel.findById(userId).select('avatarUrl');
    if (!user) {
      throw new NotFoundException('User not found.');
    }

    try {
      newAvatarUrl = await this.cloudinaryService.uploadImage(filePath);

      if (user.avatarUrl) {
        const oldPublicId = this.cloudinaryService.getPublicIdFromUrl(user.avatarUrl);

        if (oldPublicId) {
          await this.cloudinaryService.deleteImage(oldPublicId);
        }
      }

      const updatedUser = await this.userModel.findByIdAndUpdate(
        userId,
        { $set: { avatarUrl: newAvatarUrl } },
        { new: true, select: '-password' }
      );

      await fs.unlink(filePath);

      // Invalidate user cache after avatar update
      this.cacheInvalidation.emitUserUpdated(userId);

      return updatedUser;
    } catch (error: unknown) {
      if (filePath) {
        await fs.unlink(filePath).catch(err => console.error('Cleanup error:', err));
      }
      if (error instanceof Error) {
        throw error;
      }
      throw Object.assign(new Error('An unexpected error occurred while updating user avatar'), {
        cause: error,
      });
    }
  }

  async getSuggestedUsers({
    userId = null,
    limit = 8,
  }: {
    userId?: string | null;
    limit?: number;
  }) {
    if (!userId) {
      return await this.userModel
        .find({ isBanned: { $ne: true } })
        .sort({ 'stats.followerCount': -1, createdAt: -1 })
        .limit(limit)
        .select('username firstName lastName avatarUrl bio stats isBanned');
    }

    const blocked = await this.safety.unavailableUserIds(userId);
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
            _id: { $nin: [...followedIds, ...blocked, new Types.ObjectId(userId)] },
          },
        },
        { $sort: { mutualCount: -1 } },
        {
          $lookup: {
            from: 'users',
            localField: '_id',
            foreignField: '_id',
            as: 'user',
          },
        },
        { $unwind: '$user' },
        { $match: { 'user.isBanned': { $ne: true } } },
        { $limit: limit },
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
    const rows = blocked.length
      ? await loadSuggestions()
      : await this.userCache.getSuggestedUsers(userId, loadSuggestions);
    const excluded = new Set(blocked.map(String));
    return rows.filter(row => !excluded.has(String(row._id)));
  }

  async toggleFollow(followerId: string, targetId: string) {
    if (!isObjectIdOrHexString(targetId)) throw new BadRequestException('Invalid user ID');
    targetId = targetId.toLowerCase();
    if (followerId === targetId) throw new BadRequestException('You cannot follow yourself.');

    let event: INotification | undefined;
    const result = await this.followModel.db.transaction(async session => {
      event = undefined;
      await this.safety.lockActiveUser(followerId, session);
      await this.safety.assertCanInteract(followerId, targetId, session);
      if (
        !(await this.userModel.exists({ _id: targetId, isBanned: { $ne: true } }).session(session))
      ) {
        throw new NotFoundException('User not found');
      }
      const filter = { follower: followerId, following: targetId };
      const existing = await this.followModel.deleteOne(filter, { session });
      if (!existing.deletedCount) await this.followModel.create([filter], { session });
      const delta = existing.deletedCount ? -1 : 1;
      const follower = await this.userModel
        .findOneAndUpdate(
          { _id: followerId },
          { $inc: { 'stats.followingCount': delta } },
          { session, new: true, projection: { 'stats.followingCount': 1 } }
        )
        .lean();
      const target = await this.userModel
        .findOneAndUpdate(
          { _id: targetId },
          { $inc: { 'stats.followerCount': delta } },
          { session, new: true, projection: { 'stats.followerCount': 1 } }
        )
        .lean();
      if (delta === 1)
        event = await writeActivity(this.followModel.db, session, {
          recipient: targetId,
          sender: followerId,
          type: 'FOLLOW_USER',
          message: 'Someone started following you',
          referenceId: followerId,
          referenceType: 'User',
        });
      else
        await this.followModel.db
          .model('Notification')
          .deleteMany(
            { recipient: targetId, sender: followerId, type: 'FOLLOW_USER' },
            { session }
          );
      return {
        followed: delta === 1,
        followerCount: target.stats.followerCount,
        followingCount: follower.stats.followingCount,
      };
    });

    publishActivity(event);
    this.cacheInvalidation.emitFollowToggled(followerId, targetId);
    return {
      ...result,
      message: result.followed ? 'Followed successfully' : 'Unfollowed successfully',
    };
  }

  async getUserRequotes({
    userId,
    viewerId,
    cursor = null,
    limit = 20,
  }: {
    userId: string;
    viewerId: string;
    cursor?: string | null;
    limit?: number;
  }) {
    if (!isObjectIdOrHexString(userId)) throw new BadRequestException('Invalid user ID');
    if (!(await this.userModel.exists({ _id: userId, isBanned: { $ne: true } })))
      throw new NotFoundException('User not found');
    await this.safety.assertCanInteract(viewerId, userId);
    const query: FilterQuery<IQuote> = {
      creator: userId,
      isRequote: true,
      isHiddenBySystem: false,
    };

    if (cursor) {
      Object.assign(query, buildCursorQuery(cursor, '_id', -1));
    }

    const quotes = await this.quoteModel
      .find(query)
      .sort({ _id: -1 })
      .limit(limit + 1)
      .populate('creator', 'username firstName lastName avatarUrl')
      .lean();

    const { data, pagination } = processPaginatedResults(quotes, limit, ['_id']);

    return {
      quotes: await this.viewer.serialize(data, viewerId),
      pagination: { cursor: pagination.cursor, hasMore: pagination.hasMore },
    };
  }

  async getFollowers({
    userId,
    currentUserId,
    cursor = null,
    limit = 20,
  }: {
    userId: string;
    currentUserId?: string;
    cursor?: string | null;
    limit?: number;
  }) {
    if (!isObjectIdOrHexString(userId)) throw new BadRequestException('Invalid user ID');
    if (!Number.isInteger(limit) || limit < 1 || limit > 50)
      throw new BadRequestException('limit must be between 1 and 50');
    if (!(await this.userModel.exists({ _id: userId, isBanned: { $ne: true } })))
      throw new NotFoundException('User not found');
    if (currentUserId) await this.safety.assertCanInteract(currentUserId, userId);
    const blocked = currentUserId ? await this.safety.unavailableUserIds(currentUserId) : [];
    const query: FilterQuery<IFollow> = { following: userId };
    if (cursor) {
      Object.assign(query, buildCursorQuery(cursor, '_id', -1));
    }

    const follows = await this.followModel
      .find(query)
      .sort({ _id: -1 })
      .limit(limit + 1)
      .populate({
        path: 'follower',
        select: 'username firstName lastName avatarUrl bio stats',
        match: { _id: { $nin: blocked }, isBanned: { $ne: true } },
      })
      .lean();

    const { data, pagination } = processPaginatedResults(follows, limit, ['_id']);

    const followerList = data.map(follow => follow.follower as unknown as IUser).filter(Boolean);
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
        ...user,
        isFollowing: followingSet.has(user._id.toString()),
      })),
      pagination,
    };
  }

  async getFollowing({
    userId,
    currentUserId,
    cursor = null,
    limit = 20,
  }: {
    userId: string;
    currentUserId?: string;
    cursor?: string | null;
    limit?: number;
  }) {
    if (!isObjectIdOrHexString(userId)) throw new BadRequestException('Invalid user ID');
    if (!Number.isInteger(limit) || limit < 1 || limit > 50)
      throw new BadRequestException('limit must be between 1 and 50');
    if (!(await this.userModel.exists({ _id: userId, isBanned: { $ne: true } })))
      throw new NotFoundException('User not found');
    if (currentUserId) await this.safety.assertCanInteract(currentUserId, userId);
    const blocked = currentUserId ? await this.safety.unavailableUserIds(currentUserId) : [];
    const query: FilterQuery<IFollow> = { follower: userId };
    if (cursor) {
      Object.assign(query, buildCursorQuery(cursor, '_id', -1));
    }

    const follows = await this.followModel
      .find(query)
      .sort({ _id: -1 })
      .limit(limit + 1)
      .populate({
        path: 'following',
        select: 'username firstName lastName avatarUrl bio stats',
        match: { _id: { $nin: blocked }, isBanned: { $ne: true } },
      })
      .lean();

    const { data, pagination } = processPaginatedResults(follows, limit, ['_id']);

    const followingList = data.map(follow => follow.following as unknown as IUser).filter(Boolean);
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
        ...user,
        followsYou: followedBySet.has(user._id.toString()),
      })),
      pagination,
    };
  }
}
