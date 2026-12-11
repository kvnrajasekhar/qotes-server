import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../../shared/guards/auth.guard';
import { AuthenticatedRequest } from '../../shared/interfaces/authenticated-request.interface';
import { SafetyService } from './safety.service';
import { ReportDto } from './safety.dto';

@Controller('safety')
@UseGuards(AuthGuard)
export class SafetyController {
  constructor(private readonly safety: SafetyService) {}

  @Get('blocks')
  blocks(@Req() req: AuthenticatedRequest, @Query('cursor') cursor?: string) {
    return this.safety.listBlocks(req.user.userId, cursor);
  }

  @Post('block/:userId')
  @HttpCode(200)
  block(@Req() req: AuthenticatedRequest, @Param('userId') userId: string) {
    return this.safety.setBlock(req.user.userId, userId, true);
  }

  @Delete('block/:userId')
  unblock(@Req() req: AuthenticatedRequest, @Param('userId') userId: string) {
    return this.safety.setBlock(req.user.userId, userId, false);
  }

  @Post('report')
  report(@Req() req: AuthenticatedRequest, @Body() body: ReportDto) {
    return this.safety.report(req.user.userId, body);
  }
}
