"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
var __param = (this && this.__param) || function (paramIndex, decorator) {
    return function (target, key) { decorator(target, key, paramIndex); }
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.QuotesController = void 0;
const common_1 = require("@nestjs/common");
const quotes_service_1 = require("./quotes.service");
const response_interceptor_1 = require("../../shared/interceptors/response.interceptor");
const auth_guard_1 = require("../../shared/guards/auth.guard");
let QuotesController = class QuotesController {
    constructor(quotesService) {
        this.quotesService = quotesService;
    }
    async createQuote(req, body) {
        const { text, author, category, hashtags, taggedUsers = [], isRequote = false, parentQuoteId = null, } = (body ?? {});
        if (!isRequote && (typeof text !== 'string' || !text.trim())) {
            throw new common_1.BadRequestException('Quote text is required');
        }
        if (typeof isRequote !== 'boolean')
            throw new common_1.BadRequestException('isRequote must be a boolean');
        if (isRequote && !parentQuoteId) {
            throw new common_1.BadRequestException('Parent quote ID is required for requote');
        }
        if (!Array.isArray(taggedUsers))
            throw new common_1.BadRequestException('taggedUsers must be an array');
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
    async getQuotesByUser(req, cursor, limit) {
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
    async getQuoteById(quoteId, req) {
        const quote = await this.quotesService.getQuoteById(quoteId, req.user.userId);
        if (!quote) {
            throw new common_1.NotFoundException('Quote not found');
        }
        return {
            success: true,
            statusCode: 200,
            message: 'Quote retrieved successfully',
            data: quote,
        };
    }
    async getAllQuotes(req) {
        const quotes = await this.quotesService.getAllQuotes(req.user.userId);
        return {
            success: true,
            statusCode: 200,
            message: 'Quotes retrieved successfully',
            data: quotes,
        };
    }
    async updateQuote(req, quoteId, updateData) {
        const updatedQuote = await this.quotesService.updateQuote(quoteId, req.user.userId, updateData);
        if (!updatedQuote) {
            throw new common_1.NotFoundException('Quote not found or update failed');
        }
        return {
            success: true,
            statusCode: 200,
            message: 'Quote updated successfully',
            data: updatedQuote,
        };
    }
    async deleteQuote(quoteId, req) {
        const deletedQuote = await this.quotesService.deleteQuote(quoteId, req.user.userId);
        if (!deletedQuote) {
            throw new common_1.NotFoundException('Quote not found or deletion failed');
        }
        return {
            success: true,
            statusCode: 200,
            message: 'Quote deleted successfully',
            data: deletedQuote,
        };
    }
};
exports.QuotesController = QuotesController;
__decorate([
    (0, common_1.Post)(),
    __param(0, (0, common_1.Request)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], QuotesController.prototype, "createQuote", null);
__decorate([
    (0, common_1.Get)('me'),
    __param(0, (0, common_1.Request)()),
    __param(1, (0, common_1.Query)('cursor')),
    __param(2, (0, common_1.Query)('limit')),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, String]),
    __metadata("design:returntype", Promise)
], QuotesController.prototype, "getQuotesByUser", null);
__decorate([
    (0, common_1.Get)(':id'),
    __param(0, (0, common_1.Param)('id')),
    __param(1, (0, common_1.Request)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [String, Object]),
    __metadata("design:returntype", Promise)
], QuotesController.prototype, "getQuoteById", null);
__decorate([
    (0, common_1.Get)(),
    __param(0, (0, common_1.Request)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", Promise)
], QuotesController.prototype, "getAllQuotes", null);
__decorate([
    (0, common_1.Patch)(':id'),
    __param(0, (0, common_1.Request)()),
    __param(1, (0, common_1.Param)('id')),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, Object]),
    __metadata("design:returntype", Promise)
], QuotesController.prototype, "updateQuote", null);
__decorate([
    (0, common_1.Delete)(':id'),
    __param(0, (0, common_1.Param)('id')),
    __param(1, (0, common_1.Request)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [String, Object]),
    __metadata("design:returntype", Promise)
], QuotesController.prototype, "deleteQuote", null);
exports.QuotesController = QuotesController = __decorate([
    (0, common_1.Controller)('quote'),
    (0, common_1.UseInterceptors)(response_interceptor_1.ResponseInterceptor),
    (0, common_1.UseGuards)(auth_guard_1.AuthGuard),
    __metadata("design:paramtypes", [quotes_service_1.QuotesService])
], QuotesController);
//# sourceMappingURL=quotes.controller.js.map