import { OptionalJwtAuthGuard } from '../auth/guards/optional-jwt-auth.guard';
import { Controller, UseInterceptors, Get, Param, Query, UseGuards, Request } from '@nestjs/common';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { FeedPageDto } from '../../shared/validation/cursor-page.dto';
import { FeedsService } from './feeds.service';
import { ResponseInterceptor } from '../../shared/interceptors/response.interceptor';
import { AuthGuard } from '../../shared/guards/auth.guard';
import { AuthenticatedRequest } from '../../shared/interfaces/authenticated-request.interface';

@Controller('feed')
@UseInterceptors(ResponseInterceptor)
@UseGuards(ThrottlerGuard)
@Throttle({ default: { limit: 30, ttl: 60000 } })
export class FeedsController {
  constructor(private feedsService: FeedsService) {}

  @Get(['global', ''])
  @UseGuards(OptionalJwtAuthGuard)
  async getGlobalFeed(
    @Request() req: AuthenticatedRequest,
    @Query() { cursor, limit, category }: FeedPageDto
  ) {
    const result = await this.feedsService.getGlobalFeed({
      userId: req.user?.userId,
      cursor: cursor || null,
      limit,
      category,
    });
    return {
      success: true,
      statusCode: 200,
      message: 'Quotes retrieved successfully',
      data: result,
    };
  }

  @Get('following')
  @UseGuards(AuthGuard)
  async getFollowingFeed(
    @Request() req: AuthenticatedRequest,
    @Query() { cursor, limit, category }: FeedPageDto
  ) {
    const result = await this.feedsService.getFollowingFeed({
      userId: req.user.userId,
      cursor,
      limit,
      category,
    });
    return {
      success: true,
      statusCode: 200,
      message: 'Feed loaded',
      data: result,
    };
  }

  @Get('discover')
  @UseGuards(AuthGuard)
  async getDiscoverFeed(
    @Request() req: AuthenticatedRequest,
    @Query() { cursor, limit, category }: FeedPageDto
  ) {
    const result = await this.feedsService.getDiscoverFeed({
      userId: req.user.userId,
      cursor,
      limit,
      category,
    });
    return {
      success: true,
      statusCode: 200,
      message: 'Discover feed loaded',
      data: result,
    };
  }

  @Get('q/:targetuserId')
  @UseGuards(OptionalJwtAuthGuard)
  async getUserQuotes(
    @Request() req: AuthenticatedRequest,
    @Param('targetuserId') targetuserId: string,
    @Query() { cursor, limit, category }: FeedPageDto
  ) {
    const result = await this.feedsService.getUserQuotes({
      targetUserId: targetuserId,
      viewerId: req.user?.userId,
      cursor: cursor || null,
      limit,
      category,
    });
    return {
      success: true,
      statusCode: 200,
      message: 'User quotes retrieved successfully',
      data: result,
    };
  }
}
