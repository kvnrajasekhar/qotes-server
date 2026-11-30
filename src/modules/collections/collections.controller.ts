import { Body, Controller, Delete, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../../shared/guards/auth.guard';
import { AuthenticatedRequest } from '../../shared/interfaces/authenticated-request.interface';
import { CollectionsService } from './collections.service';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';

@Controller('collections')
@UseGuards(AuthGuard, ThrottlerGuard)
export class CollectionsController {
  constructor(private readonly collections: CollectionsService) {}

  @Get()
  getCollections(@Req() req: AuthenticatedRequest) {
    return this.collections.getUserCollections(req.user.userId);
  }

  @Get(':id/items')
  getItems(
    @Req() req: AuthenticatedRequest,
    @Param('id') id: string,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string
  ) {
    return this.collections.getItems(req.user.userId, id, cursor, limit);
  }

  @Post(':id/items')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  addItem(
    @Req() req: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() body: { quoteId: string }
  ) {
    return this.collections.addItem(req.user.userId, id, body?.quoteId);
  }

  @Delete(':id/items/:quoteId')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  removeItem(
    @Req() req: AuthenticatedRequest,
    @Param('id') id: string,
    @Param('quoteId') quoteId: string
  ) {
    return this.collections.removeItem(req.user.userId, id, quoteId);
  }
}
