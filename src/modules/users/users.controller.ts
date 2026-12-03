import { OptionalJwtAuthGuard } from '../auth/guards/optional-jwt-auth.guard';
import { AccountDeletionService } from './account-deletion.service';
import type { Response } from 'express';
import {
  Controller,
  Get,
  Delete,
  HttpCode,
  Res,
  Post,
  Patch,
  Put,
  Param,
  Query,
  Body,
  Req,
  UseGuards,
  HttpStatus,
  UseInterceptors,
  UploadedFile,
  NotFoundException,
  UnauthorizedException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { diskStorage } from 'multer';
import { extname } from 'path';
import { UsersService } from './users.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ResponseInterceptor } from '../../shared/interceptors/response.interceptor';
import { AuthenticatedRequest } from '../../shared/interfaces/authenticated-request.interface';
import { PreferencesUpdateDto, ProfileUpdateDto } from './users.dto';

const multerConfig = {
  storage: diskStorage({
    destination: './uploads',
    filename: (
      req: Express.Request,
      file: Express.Multer.File,
      cb: (error: Error | null, filename?: string) => void
    ) => {
      const randomName = Array(32)
        .fill(null)
        .map(() => Math.round(Math.random() * 16).toString(16))
        .join('');
      cb(null, `${randomName}${extname(file.originalname)}`);
    },
  }),
};

@Controller('user')
@UseInterceptors(ResponseInterceptor)
export class UsersController {
  constructor(
    private readonly usersService: UsersService,
    private readonly accountDeletion: AccountDeletionService
  ) {}

  @Get('profile/me')
  @UseGuards(JwtAuthGuard)
  async getProfile(@Req() req: AuthenticatedRequest) {
    const currentUserId = req.user?.userId || req.user?.id || req.user?._id;

    if (!currentUserId) {
      throw new UnauthorizedException('Unauthorized: Invalid token payload');
    }

    const user = await this.usersService.findUserById(currentUserId);
    if (!user) {
      throw new NotFoundException('User not found');
    }

    return {
      success: true,
      statusCode: HttpStatus.OK,
      message: 'User profile retrieved successfully',
      data: user,
    };
  }

  @Get(':id/preferences')
  @UseGuards(JwtAuthGuard, ThrottlerGuard)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async getPreferences(@Req() req: AuthenticatedRequest, @Param('id') id: string) {
    const userId = req.user?.userId || req.user?.id;
    if (id !== userId) throw new ForbiddenException('Cannot access another user’s preferences');
    return this.usersService.getPreferences(id);
  }

  @Post(':id/preferences')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard, ThrottlerGuard)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async updatePreferences(
    @Req() req: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() body: PreferencesUpdateDto
  ) {
    const userId = req.user?.userId || req.user?.id;
    if (id !== userId) throw new ForbiddenException('Cannot modify another user’s preferences');
    return this.usersService.updatePreferences(id, body ?? {});
  }

  @Delete('profile/me')
  @UseGuards(JwtAuthGuard)
  @HttpCode(204)
  async deleteProfile(@Req() req: AuthenticatedRequest, @Res({ passthrough: true }) res: Response) {
    await this.accountDeletion.delete(req.user.userId);
    res.clearCookie('refreshToken');
  }

  @Patch('profile/me')
  @UseGuards(JwtAuthGuard, ThrottlerGuard)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async updateProfile(@Req() req: AuthenticatedRequest, @Body() body: ProfileUpdateDto) {
    const userId = req.user?.userId || req.user?.id;
    const updatedUserProfile = await this.usersService.updateUserProfile(userId, body);

    return {
      success: true,
      statusCode: HttpStatus.OK,
      message: 'User profile updated successfully',
      data: updatedUserProfile,
    };
  }

  @Put('avatar')
  @UseGuards(JwtAuthGuard)
  @UseInterceptors(FileInterceptor('avatar', multerConfig))
  async updateAvatar(
    @Req() req: AuthenticatedRequest,
    @UploadedFile() avatarFile: Express.Multer.File
  ) {
    const userId = req.user?.userId || req.user?.id;

    if (!avatarFile) {
      throw new BadRequestException('No image file uploaded.');
    }

    const updatedUser = await this.usersService.updateUserAvatar(userId, avatarFile);

    return {
      success: true,
      statusCode: HttpStatus.OK,
      message: 'Avatar updated successfully.',
      data: { avatarUrl: updatedUser.avatarUrl },
    };
  }

  @Get('suggested')
  @UseGuards(JwtAuthGuard)
  async getSuggestedUsers(@Req() req: AuthenticatedRequest, @Query('limit') limit?: string) {
    const userId = req.user?.userId || req.user?.id || null;
    const parsedLimit = parseInt(limit || '8', 10) || 8;

    const suggestedUsers = await this.usersService.getSuggestedUsers({
      userId,
      limit: parsedLimit,
    });

    return {
      success: true,
      statusCode: HttpStatus.OK,
      message: 'Suggested users retrieved successfully',
      data: suggestedUsers,
    };
  }

  @Get('suggested/public')
  async getPublicSuggestedUsers(@Query('limit') limit?: string) {
    const parsedLimit = parseInt(limit || '8', 10) || 8;

    const suggestedUsers = await this.usersService.getSuggestedUsers({
      userId: null,
      limit: parsedLimit,
    });

    return {
      success: true,
      statusCode: HttpStatus.OK,
      message: 'Public suggested users retrieved successfully',
      data: suggestedUsers,
    };
  }

  @Get('u/:username')
  @UseGuards(OptionalJwtAuthGuard)
  async getUserByUsername(@Param('username') username: string, @Req() req: AuthenticatedRequest) {
    const viewerId = req.user?.userId || req.user?.id || null;
    const user = await this.usersService.getUserByUsername(username, viewerId);

    return {
      success: true,
      statusCode: HttpStatus.OK,
      message: 'User retrieved successfully',
      data: user,
    };
  }

  @Post([':id/follow', 'follow/:id'])
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  async toggleFollow(@Req() req: AuthenticatedRequest, @Param('id') targetId: string) {
    const followerId = req.user?.userId || req.user?.id;
    const result = await this.usersService.toggleFollow(followerId, targetId);

    return {
      success: true,
      statusCode: HttpStatus.OK,
      message: result.message,
      data: {
        followed: result.followed,
        followerCount: result.followerCount,
        followingCount: result.followingCount,
      },
    };
  }

  @Get('me/following')
  @UseGuards(JwtAuthGuard)
  async getMyFollowing(
    @Req() req: AuthenticatedRequest,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string
  ) {
    const currentUserId = req.user?.userId || req.user?.id;
    const data = await this.usersService.getFollowing({
      userId: currentUserId,
      currentUserId,
      cursor,
      limit: parseInt(limit || '20', 10) || 20,
    });

    return {
      success: true,
      statusCode: HttpStatus.OK,
      message: 'Following fetched',
      data,
    };
  }

  @Get('me/followers')
  @UseGuards(JwtAuthGuard)
  async getMyFollowers(
    @Req() req: AuthenticatedRequest,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string
  ) {
    const currentUserId = req.user?.userId || req.user?.id;
    const data = await this.usersService.getFollowers({
      userId: currentUserId,
      currentUserId,
      cursor,
      limit: parseInt(limit || '20', 10) || 20,
    });

    return {
      success: true,
      statusCode: HttpStatus.OK,
      message: 'Followers fetched',
      data,
    };
  }

  @Get(':userId/requotes')
  @UseGuards(JwtAuthGuard)
  async getRequotes(
    @Param('userId') userId: string,
    @Req() req: AuthenticatedRequest,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string
  ) {
    const currentUserId = req.user?.userId || req.user?.id;
    const targetUserId = userId === 'me' ? currentUserId : userId;

    const data = await this.usersService.getUserRequotes({
      userId: targetUserId,
      viewerId: currentUserId,
      cursor,
      limit: parseInt(limit || '20', 10) || 20,
    });

    return {
      success: true,
      statusCode: HttpStatus.OK,
      message: 'Requotes fetched',
      data,
    };
  }

  @Get(':userId/followers')
  @UseGuards(JwtAuthGuard)
  async getUserFollowers(
    @Param('userId') userId: string,
    @Req() req: AuthenticatedRequest,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string
  ) {
    const currentUserId = req.user?.userId || req.user?.id;
    const data = await this.usersService.getFollowers({
      userId,
      currentUserId,
      cursor,
      limit: parseInt(limit || '20', 10) || 20,
    });

    return {
      success: true,
      statusCode: HttpStatus.OK,
      message: 'Followers fetched',
      data,
    };
  }

  @Get(':userId/following')
  @UseGuards(JwtAuthGuard)
  async getUserFollowing(
    @Param('userId') userId: string,
    @Req() req: AuthenticatedRequest,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string
  ) {
    const currentUserId = req.user?.userId || req.user?.id;
    const data = await this.usersService.getFollowing({
      userId,
      currentUserId,
      cursor,
      limit: parseInt(limit || '20', 10) || 20,
    });

    return {
      success: true,
      statusCode: HttpStatus.OK,
      message: 'Following fetched',
      data,
    };
  }
}
