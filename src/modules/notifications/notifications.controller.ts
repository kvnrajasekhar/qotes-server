import {
  Controller,
  UseInterceptors,
  Get,
  Patch,
  Delete,
  Param,
  Query,
  UseGuards,
  Request,
  Post,
  HttpCode,
  BadRequestException,
} from '@nestjs/common';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { NotificationsService } from './notifications.service';
import { ResponseInterceptor } from '../../shared/interceptors/response.interceptor';
import { AuthGuard } from '../../shared/guards/auth.guard';
import { AuthenticatedRequest } from '../../shared/interfaces/authenticated-request.interface';

@Controller('notification')
@UseInterceptors(ResponseInterceptor)
@UseGuards(AuthGuard, ThrottlerGuard)
export class NotificationsController {
  constructor(private notificationsService: NotificationsService) {}

  @Get()
  @Throttle({ default: { limit: 100, ttl: 60000 } })
  async getNotifications(
    @Request() req: AuthenticatedRequest,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
    @Query('unreadOnly') unreadOnly?: string
  ) {
    const userId = req.user?.id;
    const parsedLimit = limit === undefined ? 20 : Number(limit);
    if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 50) {
      throw new BadRequestException('limit must be an integer between 1 and 50');
    }
    if (unreadOnly !== undefined && !['true', 'false'].includes(unreadOnly))
      throw new BadRequestException('unreadOnly must be true or false');
    const parsedUnreadOnly =
      typeof unreadOnly === 'string' ? unreadOnly.toLowerCase() === 'true' : Boolean(unreadOnly);

    const result = await this.notificationsService.getNotifications(userId, {
      cursor: typeof cursor === 'string' ? cursor : null,
      limit: parsedLimit,
      unreadOnly: parsedUnreadOnly,
    });

    return {
      success: true,
      statusCode: 200,
      message: 'Notifications retrieved successfully',
      data: result,
    };
  }

  @Get('unread-count')
  @Throttle({ default: { limit: 100, ttl: 60000 } })
  async getUnreadCount(@Request() req: AuthenticatedRequest) {
    const userId = req.user?.id;
    const unreadCount = await this.notificationsService.getUnreadCount(userId);

    return {
      success: true,
      statusCode: 200,
      message: 'Unread count retrieved successfully',
      data: { unreadCount },
    };
  }

  @Patch(':id/read')
  @Throttle({ default: { limit: 100, ttl: 60000 } })
  async markAsRead(@Request() req: AuthenticatedRequest, @Param('id') notificationId: string) {
    const userId = req.user?.id;
    const notification = await this.notificationsService.markAsRead(notificationId, userId);

    return {
      success: true,
      statusCode: 200,
      message: 'Notification marked as read',
      data: notification,
    };
  }

  @Post('read-all')
  @HttpCode(200)
  @Throttle({ default: { limit: 100, ttl: 60000 } })
  async markAllAsRead(@Request() req: AuthenticatedRequest) {
    const userId = req.user?.id;
    const result = await this.notificationsService.markAllAsRead(userId);

    return {
      success: true,
      statusCode: 200,
      message: 'All notifications marked as read',
      data: result,
    };
  }

  @Patch('read-all')
  @HttpCode(200)
  async markAllAsReadLegacy(@Request() req: AuthenticatedRequest) {
    return this.markAllAsRead(req);
  }

  @Delete(':id')
  @Throttle({ default: { limit: 100, ttl: 60000 } })
  async deleteNotification(
    @Request() req: AuthenticatedRequest,
    @Param('id') notificationId: string
  ) {
    const userId = req.user?.id;
    const notification = await this.notificationsService.deleteNotification(notificationId, userId);

    return {
      success: true,
      statusCode: 200,
      message: 'Notification deleted successfully',
      data: notification,
    };
  }
}
