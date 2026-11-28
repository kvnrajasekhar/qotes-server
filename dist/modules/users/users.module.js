"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.UsersModule = void 0;
const account_deletion_service_1 = require("./account-deletion.service");
const quote_viewer_module_1 = require("../quotes/quote-viewer.module");
const safety_module_1 = require("../safety/safety.module");
const common_1 = require("@nestjs/common");
const mongoose_1 = require("@nestjs/mongoose");
const throttler_1 = require("@nestjs/throttler");
const users_controller_1 = require("./users.controller");
const users_service_1 = require("./users.service");
const user_model_1 = require("../../models/user.model");
const follow_model_1 = require("../../models/follow.model");
const quote_model_1 = require("../../models/quote.model");
const media_module_1 = require("../../infrastructure/media/media.module");
const queues_module_1 = require("../../shared/queues/queues.module");
const cache_module_1 = require("../../infrastructure/cache/cache.module");
const auth_module_1 = require("../auth/auth.module");
let UsersModule = class UsersModule {
};
exports.UsersModule = UsersModule;
exports.UsersModule = UsersModule = __decorate([
    (0, common_1.Module)({
        imports: [
            safety_module_1.SafetyModule,
            quote_viewer_module_1.QuoteViewerModule,
            mongoose_1.MongooseModule.forFeature([
                { name: 'User', schema: user_model_1.UserSchema },
                { name: 'Follow', schema: follow_model_1.FollowSchema },
                { name: 'Quote', schema: quote_model_1.QuoteSchema },
            ]),
            auth_module_1.AuthModule,
            throttler_1.ThrottlerModule,
            media_module_1.MediaModule,
            queues_module_1.QueuesModule,
            cache_module_1.CacheModule,
        ],
        controllers: [users_controller_1.UsersController],
        providers: [users_service_1.UsersService, account_deletion_service_1.AccountDeletionService],
        exports: [users_service_1.UsersService],
    })
], UsersModule);
//# sourceMappingURL=users.module.js.map