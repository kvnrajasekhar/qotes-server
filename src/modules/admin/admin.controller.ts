import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AuthenticatedRequest } from '../../shared/interfaces/authenticated-request.interface';
import { UserPageDto } from '../../shared/validation/cursor-page.dto';
import { AdminService } from './admin.service';
import { OwnerGuard } from './owner.guard';
import { ModerationDecisionDto, ReportQueueDto } from './admin.dto';

@Controller('admin')
@UseGuards(ThrottlerGuard, JwtAuthGuard, OwnerGuard)
@Throttle({ default: { limit: 30, ttl: 60000 } })
export class AdminController {
  constructor(private readonly admin: AdminService) {}
  @Get('reports')
  reports(@Query() page: ReportQueueDto) {
    return this.admin.reportQueue(page);
  }
  @Get('reports/:caseId')
  detail(@Param('caseId') id: string, @Query() page: UserPageDto) {
    return this.admin.reportDetail(id, page);
  }
  @Get('reports/:caseId/history')
  history(@Param('caseId') id: string, @Query() page: UserPageDto) {
    return this.admin.history(id, page);
  }
  @Get('history')
  allHistory(@Query() page: UserPageDto) {
    return this.admin.history(undefined, page);
  }
  @Post('reports/:caseId/decision')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  decide(
    @Req() req: AuthenticatedRequest,
    @Param('caseId') id: string,
    @Body() body: ModerationDecisionDto
  ) {
    return this.admin.decide(id, req.user.userId, body);
  }
}
