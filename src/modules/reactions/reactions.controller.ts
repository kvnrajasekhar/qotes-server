import { OptionalJwtAuthGuard } from '../auth/guards/optional-jwt-auth.guard';
import {
  BadRequestException,
  Body,
  Headers,
  Controller,
  Get,
  Param,
  Post,
  HttpCode,
  Query,
  Request,
  UnauthorizedException,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { ReactionsService } from './reactions.service';
import { ResponseInterceptor } from '../../shared/interceptors/response.interceptor';
import { AuthGuard } from '../../shared/guards/auth.guard';
import { AuthenticatedRequest } from '../../shared/interfaces/authenticated-request.interface';

@Controller('reaction')
@UseInterceptors(ResponseInterceptor)
@UseGuards(ThrottlerGuard)
export class ReactionsController {
  constructor(private reactionsService: ReactionsService) {}

  @Post(':quoteId/toggle')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  async toggleReaction(
    @Param('quoteId') quoteId: string,
    @Request() req: AuthenticatedRequest,
    @Body() body: { type?: unknown },
    @Headers('idempotency-key') idempotencyKey?: string
  ) {
    const userId = req.user?.userId || req.user?.id;
    if (!userId) {
      throw new UnauthorizedException('Authenticated user is required');
    }
    if (!body || typeof body.type !== 'string') {
      throw new BadRequestException('Reaction type is required');
    }
    if (
      idempotencyKey !== undefined &&
      (idempotencyKey.length < 8 || idempotencyKey.length > 128)
    ) {
      throw new BadRequestException('Idempotency-Key must be 8 to 128 characters');
    }

    const data = await this.reactionsService.toggleReaction(
      userId,
      quoteId,
      body.type,
      idempotencyKey
    );

    return {
      success: true,
      statusCode: 200,
      message: 'Reaction updated successfully',
      data,
    };
  }

  @Get(':quoteId/users')
  @UseGuards(OptionalJwtAuthGuard)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async getReactionUsers(
    @Request() req: AuthenticatedRequest,
    @Param('quoteId') quoteId: string,
    @Query('type') type?: string,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string
  ) {
    const data = await this.reactionsService.getReactionUsers({
      quoteId,
      viewerId: req.user?.userId,
      type,
      cursor,
      limit: this.parseLimit(limit),
    });

    return {
      success: true,
      statusCode: 200,
      message: 'Reaction users retrieved',
      data,
    };
  }

  @Get(':quoteId')
  @UseGuards(OptionalJwtAuthGuard)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async getReactionBreakdown(
    @Param('quoteId') quoteId: string,
    @Request() req: AuthenticatedRequest
  ) {
    const data = await this.reactionsService.getReactionBreakdown(quoteId, req.user?.userId);
    return {
      success: true,
      statusCode: 200,
      message: 'Reaction breakdown retrieved',
      data,
    };
  }

  private parseLimit(limit?: string): number {
    if (limit === undefined) {
      return 20;
    }

    const parsedLimit = Number(limit);
    if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 100) {
      throw new BadRequestException('Limit must be an integer between 1 and 100');
    }
    return parsedLimit;
  }
}
