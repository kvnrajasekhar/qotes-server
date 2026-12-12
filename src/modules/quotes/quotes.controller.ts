import { OptionalJwtAuthGuard } from '../auth/guards/optional-jwt-auth.guard';
import {
  Controller,
  NotFoundException,
  UseInterceptors,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Query,
  UseGuards,
  Request,
  Body,
} from '@nestjs/common';
import { QuotesService } from './quotes.service';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { ResponseInterceptor } from '../../shared/interceptors/response.interceptor';
import { AuthGuard } from '../../shared/guards/auth.guard';
import { AuthenticatedRequest } from '../../shared/interfaces/authenticated-request.interface';
import { CursorPageDto } from '../../shared/validation/cursor-page.dto';
import { CreateQuoteDto, UpdateQuoteDto } from './quotes.dto';

@Controller('quote')
@UseInterceptors(ResponseInterceptor)
@UseGuards(ThrottlerGuard)
export class QuotesController {
  constructor(private quotesService: QuotesService) {}

  @Post()
  @UseGuards(AuthGuard)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async createQuote(@Request() req: AuthenticatedRequest, @Body() body: CreateQuoteDto) {
    const {
      text,
      author,
      category,
      hashtags,
      taggedUsers = [],
      isRequote = false,
      parentQuoteId = null,
    } = body;

    const newQuote = await this.quotesService.createQuote({
      text: text || '',
      author,
      category: category || '',
      hashtags: hashtags || [],
      taggedUsers: taggedUsers || [],
      creator: req.user.userId,
      isRequote,
      parentQuoteId,
    });

    return {
      success: true,
      statusCode: 201,
      message: isRequote ? 'Requote created successfully' : 'Quote created successfully',
      data: newQuote,
    };
  }

  @Get('me')
  @UseGuards(AuthGuard)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async getQuotesByUser(
    @Request() req: AuthenticatedRequest,
    @Query() { cursor, limit }: CursorPageDto
  ) {
    const userId = req.user.id;
    const userQuotes = await this.quotesService.getQuotesByUser({
      userId,
      cursor: cursor || null,
      limit,
    });
    if (!userQuotes) {
      throw new NotFoundException('No quotes found for this user');
    }
    return {
      success: true,
      statusCode: 200,
      message: 'User quotes retrieved successfully',
      data: userQuotes,
    };
  }

  @Get(':id')
  @UseGuards(OptionalJwtAuthGuard)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async getQuoteById(@Param('id') quoteId: string, @Request() req: AuthenticatedRequest) {
    const quote = await this.quotesService.getQuoteById(quoteId, req.user?.userId);
    if (!quote) {
      throw new NotFoundException('Quote not found');
    }
    return {
      success: true,
      statusCode: 200,
      message: 'Quote retrieved successfully',
      data: quote,
    };
  }

  @Get()
  @UseGuards(OptionalJwtAuthGuard)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async getAllQuotes(
    @Request() req: AuthenticatedRequest,
    @Query() { cursor, limit }: CursorPageDto
  ) {
    const quotes = await this.quotesService.getAllQuotes(req.user?.userId, cursor, limit);
    return {
      success: true,
      statusCode: 200,
      message: 'Quotes retrieved successfully',
      data: quotes,
    };
  }

  @Patch(':id')
  @UseGuards(AuthGuard)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async updateQuote(
    @Request() req: AuthenticatedRequest,
    @Param('id') quoteId: string,
    @Body() updateData: UpdateQuoteDto
  ) {
    const updatedQuote = await this.quotesService.updateQuote(quoteId, req.user.userId, updateData);
    return {
      success: true,
      statusCode: 200,
      message: 'Quote updated successfully',
      data: updatedQuote,
    };
  }

  @Delete(':id')
  @UseGuards(AuthGuard)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async deleteQuote(@Param('id') quoteId: string, @Request() req: AuthenticatedRequest) {
    const deletedQuote = await this.quotesService.deleteQuote(quoteId, req.user.userId);
    if (!deletedQuote) {
      throw new NotFoundException('Quote not found or deletion failed');
    }
    return {
      success: true,
      statusCode: 200,
      message: 'Quote deleted successfully',
      data: deletedQuote,
    };
  }
}
