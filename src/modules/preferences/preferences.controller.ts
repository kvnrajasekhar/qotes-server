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
@UseGuards(AuthGuard)
export class PreferencesController {
  constructor(private preferencesService: PreferencesService) {}

  @Get('not-interested')
  list(@Request() req: AuthenticatedRequest, @Query('cursor') cursor?: string) {
    return this.preferencesService.list(req.user.id, cursor);
  }

  @Delete('not-interested/:id')
  remove(@Request() req: AuthenticatedRequest, @Param('id') id: string) {
    return this.preferencesService.remove(req.user.id, id);
  }

  @Post('not-interested')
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
