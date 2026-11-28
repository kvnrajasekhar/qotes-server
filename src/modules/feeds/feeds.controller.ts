import {
  BadRequestException,
  Controller,
  UseInterceptors,
  Get,
  Param,
  Query,
  UseGuards,
  Request,
} from '@nestjs/common';
import { FeedsService } from './feeds.service';
import { ResponseInterceptor } from '../../shared/interceptors/response.interceptor';
import { AuthGuard } from '../../shared/guards/auth.guard';
import { AuthenticatedRequest } from '../../shared/interfaces/authenticated-request.interface';

@Controller('feed')
@UseInterceptors(ResponseInterceptor)
@UseGuards(AuthGuard)
export class FeedsController {
  constructor(private feedsService: FeedsService) {}

  @Get()
  async getGlobalFeed(
    @Request() req: AuthenticatedRequest,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string
  ) {
    const result = await this.feedsService.getGlobalFeed({
      userId: req.user.userId,
      cursor: cursor || null,
      limit: this.parseLimit(limit),
    });
    return {
      success: true,
      statusCode: 200,
      message: 'Quotes retrieved successfully',
      data: result,
    };
  }

  @Get('following')
  async getFollowingFeed(
    @Request() req: AuthenticatedRequest,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string
  ) {
    const result = await this.feedsService.getFollowingFeed({
      userId: req.user.userId,
      cursor,
      limit: this.parseLimit(limit),
    });
    return {
      success: true,
      statusCode: 200,
      message: 'Feed loaded',
      data: result,
    };
  }

  @Get('discover')
  async getDiscoverFeed(
    @Request() req: AuthenticatedRequest,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string
  ) {
    const result = await this.feedsService.getDiscoverFeed({
      userId: req.user.userId,
      cursor,
      limit: this.parseLimit(limit),
    });
    return {
      success: true,
      statusCode: 200,
      message: 'Discover feed loaded',
      data: result,
    };
  }

  @Get('q/:targetuserId')
  async getUserQuotes(
    @Request() req: AuthenticatedRequest,
    @Param('targetuserId') targetuserId: string,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string
  ) {
    const result = await this.feedsService.getUserQuotes({
      targetUserId: targetuserId,
      viewerId: req.user.userId,
      cursor: cursor || null,
      limit: this.parseLimit(limit),
    });
    return {
      success: true,
      statusCode: 200,
      message: 'User quotes retrieved successfully',
      data: result,
    };
  }

  private parseLimit(value?: string) {
    const limit = value === undefined ? 10 : Number(value);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new BadRequestException('Limit must be an integer between 1 and 100');
    }
    return limit;
  }
}
