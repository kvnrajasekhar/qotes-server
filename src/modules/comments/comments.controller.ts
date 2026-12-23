import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { AuthGuard } from '../../shared/guards/auth.guard';
import { OptionalJwtAuthGuard } from '../auth/guards/optional-jwt-auth.guard';
import { AuthenticatedRequest } from '../../shared/interfaces/authenticated-request.interface';
import { CursorPageDto } from '../../shared/validation/cursor-page.dto';
import { CommentsService } from './comments.service';
import { CommentTextDto, CreateCommentDto } from './comments.dto';

@Controller(['quotes/:quoteId/comments', 'quote/:quoteId/comments'])
@UseGuards(ThrottlerGuard)
export class QuoteCommentsController {
  constructor(private readonly comments: CommentsService) {}

  @Get()
  @UseGuards(OptionalJwtAuthGuard)
  list(
    @Param('quoteId') quoteId: string,
    @Query() page: CursorPageDto,
    @Req() req: AuthenticatedRequest
  ) {
    return this.comments.list(quoteId, page, req.user?.userId);
  }

  @Post()
  @UseGuards(AuthGuard)
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  create(
    @Param('quoteId') quoteId: string,
    @Body() body: CreateCommentDto,
    @Headers('idempotency-key') key: string,
    @Req() req: AuthenticatedRequest
  ) {
    return this.comments.create(quoteId, req.user.userId, body, key);
  }
}

@Controller('comments')
@UseGuards(ThrottlerGuard)
export class CommentsController {
  constructor(private readonly comments: CommentsService) {}

  @Get('by-user/:userId')
  @UseGuards(OptionalJwtAuthGuard)
  byUser(
    @Param('userId') userId: string,
    @Query() page: CursorPageDto,
    @Req() req: AuthenticatedRequest
  ) {
    return this.comments.byUser(userId, page, req.user?.userId);
  }

  @Get(':id/replies')
  @UseGuards(OptionalJwtAuthGuard)
  replies(@Param('id') id: string, @Query() page: CursorPageDto, @Req() req: AuthenticatedRequest) {
    return this.comments.replies(id, page, req.user?.userId);
  }

  @Patch(':id')
  @UseGuards(AuthGuard)
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  edit(@Param('id') id: string, @Body() body: CommentTextDto, @Req() req: AuthenticatedRequest) {
    return this.comments.edit(id, req.user.userId, body.text);
  }

  @Delete(':id')
  @HttpCode(204)
  @UseGuards(AuthGuard)
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  async remove(@Param('id') id: string, @Req() req: AuthenticatedRequest) {
    await this.comments.remove(id, req.user.userId);
  }
}
