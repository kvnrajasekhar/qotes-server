import {
  NotificationsPageDto,
  RegisterPushTokenDto,
  RemovePushTokenDto,
} from './notifications.dto';
import {
  Body,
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
    @Query() { cursor, limit, unreadOnly }: NotificationsPageDto
  ) {
    const userId = req.user.id;
    const result = await this.notificationsService.getNotifications(userId, {
      cursor,
      limit,
      unreadOnly: unreadOnly === 'true',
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

  @Post('push-token')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async registerPushToken(
    @Request() req: AuthenticatedRequest,
    @Body() body: RegisterPushTokenDto
  ) {
    const userId = req.user?.userId || req.user?.id;
    const result = await this.notificationsService.registerPushToken(
      userId,
      body.token,
      body.platform
    );

    return {
      success: true,
      statusCode: 200,
      message: 'Push token registered successfully',
      data: result,
    };
  }

  @Delete('push-token')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async removePushToken(@Request() req: AuthenticatedRequest, @Body() body: RemovePushTokenDto) {
    const userId = req.user?.userId || req.user?.id;
    const result = await this.notificationsService.removePushToken(userId, body.token);

    return {
      success: true,
      statusCode: 200,
      message: 'Push token removed successfully',
      data: result,
    };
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
