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
exports.ReactionsController = void 0;
const optional_jwt_auth_guard_1 = require("../auth/guards/optional-jwt-auth.guard");
const common_1 = require("@nestjs/common");
const throttler_1 = require("@nestjs/throttler");
const reactions_service_1 = require("./reactions.service");
const response_interceptor_1 = require("../../shared/interceptors/response.interceptor");
const auth_guard_1 = require("../../shared/guards/auth.guard");
let ReactionsController = class ReactionsController {
    constructor(reactionsService) {
        this.reactionsService = reactionsService;
    }
    async toggleReaction(quoteId, req, body) {
        const userId = req.user?.userId || req.user?.id;
        if (!userId) {
            throw new common_1.UnauthorizedException('Authenticated user is required');
        }
        if (!body || typeof body.type !== 'string') {
            throw new common_1.BadRequestException('Reaction type is required');
        }
        const data = await this.reactionsService.toggleReaction(userId, quoteId, body.type);
        return {
            success: true,
            statusCode: 200,
            message: 'Reaction updated successfully',
            data,
        };
    }
    async getReactionUsers(req, quoteId, type, cursor, limit) {
        const data = await this.reactionsService.getReactionUsers({
            quoteId,
            viewerId: req.user?.userId,
            type,
            cursor,
            limit: this.parseLimit(limit),
        });
        return {
            success: true,
            statusCode: 200,
            message: 'Reaction users retrieved',
            data,
        };
    }
    async getReactionBreakdown(quoteId, req) {
        const data = await this.reactionsService.getReactionBreakdown(quoteId, req.user?.userId);
        return {
            success: true,
            statusCode: 200,
            message: 'Reaction breakdown retrieved',
            data,
        };
    }
    parseLimit(limit) {
        if (limit === undefined) {
            return 20;
        }
        const parsedLimit = Number(limit);
        if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 100) {
            throw new common_1.BadRequestException('Limit must be an integer between 1 and 100');
        }
        return parsedLimit;
    }
};
exports.ReactionsController = ReactionsController;
__decorate([
    (0, common_1.Post)(':quoteId/toggle'),
    (0, common_1.HttpCode)(200),
    (0, common_1.UseGuards)(auth_guard_1.AuthGuard),
    (0, throttler_1.Throttle)({ default: { limit: 20, ttl: 60000 } }),
    __param(0, (0, common_1.Param)('quoteId')),
    __param(1, (0, common_1.Request)()),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [String, Object, Object]),
    __metadata("design:returntype", Promise)
], ReactionsController.prototype, "toggleReaction", null);
__decorate([
    (0, common_1.Get)(':quoteId/users'),
    (0, common_1.UseGuards)(optional_jwt_auth_guard_1.OptionalJwtAuthGuard),
    (0, throttler_1.Throttle)({ default: { limit: 30, ttl: 60000 } }),
    __param(0, (0, common_1.Request)()),
    __param(1, (0, common_1.Param)('quoteId')),
    __param(2, (0, common_1.Query)('type')),
    __param(3, (0, common_1.Query)('cursor')),
    __param(4, (0, common_1.Query)('limit')),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, String, String, String, String]),
    __metadata("design:returntype", Promise)
], ReactionsController.prototype, "getReactionUsers", null);
__decorate([
    (0, common_1.Get)(':quoteId'),
    (0, common_1.UseGuards)(optional_jwt_auth_guard_1.OptionalJwtAuthGuard),
    (0, throttler_1.Throttle)({ default: { limit: 30, ttl: 60000 } }),
    __param(0, (0, common_1.Param)('quoteId')),
    __param(1, (0, common_1.Request)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [String, Object]),
    __metadata("design:returntype", Promise)
], ReactionsController.prototype, "getReactionBreakdown", null);
exports.ReactionsController = ReactionsController = __decorate([
    (0, common_1.Controller)('reaction'),
    (0, common_1.UseInterceptors)(response_interceptor_1.ResponseInterceptor),
    (0, common_1.UseGuards)(throttler_1.ThrottlerGuard),
    __metadata("design:paramtypes", [reactions_service_1.ReactionsService])
], ReactionsController);
//# sourceMappingURL=reactions.controller.js.map