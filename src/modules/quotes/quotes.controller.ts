import {
  Controller,
  BadRequestException,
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

@Controller('quote')
@UseInterceptors(ResponseInterceptor)
@UseGuards(AuthGuard, ThrottlerGuard)
export class QuotesController {
  constructor(private quotesService: QuotesService) {}

  @Post()
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async createQuote(@Request() req: AuthenticatedRequest, @Body() body: Record<string, unknown>) {
    const {
      text,
      author,
      category,
      hashtags,
      taggedUsers = [],
      isRequote = false,
      parentQuoteId = null,
    } = (body ?? {}) as {
      text?: string;
      author?: string;
      category?: string;
      hashtags?: string[];
      taggedUsers?: string[];
      isRequote?: boolean;
      parentQuoteId?: string | null;
    };

    if (!isRequote && (typeof text !== 'string' || !text.trim())) {
      throw new BadRequestException('Quote text is required');
    }

    if (typeof isRequote !== 'boolean')
      throw new BadRequestException('isRequote must be a boolean');
    if (isRequote && !parentQuoteId) {
      throw new BadRequestException('Parent quote ID is required for requote');
    }

    if (!Array.isArray(taggedUsers)) throw new BadRequestException('taggedUsers must be an array');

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
  async getQuotesByUser(
    @Request() req: AuthenticatedRequest,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string
  ) {
    const userId = req.user.id;
    const userQuotes = await this.quotesService.getQuotesByUser({
      userId,
      cursor: cursor || null,
      limit: limit ? Number.parseInt(limit, 10) : 20,
    });
    if (!userQuotes) {
      throw new Error('No quotes found for this user');
    }
    return {
      success: true,
      statusCode: 200,
      message: 'User quotes retrieved successfully',
      data: userQuotes,
    };
  }

  @Get(':id')
  async getQuoteById(@Param('id') quoteId: string, @Request() req: AuthenticatedRequest) {
    const quote = await this.quotesService.getQuoteById(quoteId, req.user.userId);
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
  async getAllQuotes(@Request() req: AuthenticatedRequest) {
    const quotes = await this.quotesService.getAllQuotes(req.user.userId);
    return {
      success: true,
      statusCode: 200,
      message: 'Quotes retrieved successfully',
      data: quotes,
    };
  }

  @Patch(':id')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async updateQuote(
    @Request() req: AuthenticatedRequest,
    @Param('id') quoteId: string,
    @Body() updateData: Partial<Record<string, unknown>>
  ) {
    const updatedQuote = await this.quotesService.updateQuote(quoteId, req.user.userId, updateData);
    if (!updatedQuote) {
      throw new NotFoundException('Quote not found or update failed');
    }
    return {
      success: true,
      statusCode: 200,
      message: 'Quote updated successfully',
      data: updatedQuote,
    };
  }

  @Delete(':id')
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
