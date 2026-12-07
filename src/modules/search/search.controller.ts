import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { OptionalJwtAuthGuard } from '../auth/guards/optional-jwt-auth.guard';
import { AuthenticatedRequest } from '../../shared/interfaces/authenticated-request.interface';
import { SearchDto } from './search.dto';
import { SearchService } from './search.service';

@Controller('search')
@UseGuards(OptionalJwtAuthGuard, ThrottlerGuard)
export class SearchController {
  constructor(private readonly search: SearchService) {}

  @Get()
  getResults(@Query() query: SearchDto, @Req() req: AuthenticatedRequest) {
    return this.search.search(query, req.user?.userId);
  }
}
