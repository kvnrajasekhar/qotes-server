import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { CursorDto } from '../../shared/validation/cursor-page.dto';
import {
  Controller,
  Delete,
  Get,
  Param,
  Query,
  UseInterceptors,
  Post,
  UseGuards,
  Request,
  Body,
} from '@nestjs/common';
import { PreferencesService } from './preferences.service';
import { ResponseInterceptor } from '../../shared/interceptors/response.interceptor';
import { AuthGuard } from '../../shared/guards/auth.guard';
import { AuthenticatedRequest } from '../../shared/interfaces/authenticated-request.interface';
import { NotInterestedDto } from './preferences.dto';

@Controller('preferences')
@UseInterceptors(ResponseInterceptor)
@UseGuards(AuthGuard, ThrottlerGuard)
@Throttle({ default: { limit: 30, ttl: 60000 } })
export class PreferencesController {
  constructor(private preferencesService: PreferencesService) {}

  @Get('not-interested')
  list(@Request() req: AuthenticatedRequest, @Query() { cursor }: CursorDto) {
    return this.preferencesService.list(req.user.id, cursor);
  }

  @Delete('not-interested/:id')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  remove(@Request() req: AuthenticatedRequest, @Param('id') id: string) {
    return this.preferencesService.remove(req.user.id, id);
  }

  @Post('not-interested')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async saveNotInterested(@Request() req: AuthenticatedRequest, @Body() body: NotInterestedDto) {
    const { type, targetId, reason } = body;
    const userId = req.user?.id;

    const preference = await this.preferencesService.savePreference({
      userId,
      type,
      targetId,
      reason: reason || 'NOT_INTERESTED',
    });

    return {
      success: true,
      statusCode: 201,
      message: `We'll show you less of this ${type.toLowerCase()}.`,
      data: preference,
    };
  }
}
