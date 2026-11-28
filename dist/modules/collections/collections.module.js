"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.CollectionsModule = void 0;
const auth_module_1 = require("../auth/auth.module");
const safety_module_1 = require("../safety/safety.module");
const quote_viewer_module_1 = require("../quotes/quote-viewer.module");
const common_1 = require("@nestjs/common");
const mongoose_1 = require("@nestjs/mongoose");
const collections_controller_1 = require("./collections.controller");
const collections_service_1 = require("./collections.service");
const collections_model_1 = __importStar(require("../../models/collections.model"));
const collectionItem_model_1 = __importStar(require("../../models/collectionItem.model"));
const quote_model_1 = __importStar(require("../../models/quote.model"));
const cache_module_1 = require("../../infrastructure/cache/cache.module");
let CollectionsModule = class CollectionsModule {
};
exports.CollectionsModule = CollectionsModule;
exports.CollectionsModule = CollectionsModule = __decorate([
    (0, common_1.Module)({
        imports: [
            auth_module_1.AuthModule,
            safety_module_1.SafetyModule,
            quote_viewer_module_1.QuoteViewerModule,
            mongoose_1.MongooseModule.forFeature([
                { name: collections_model_1.default.modelName, schema: collections_model_1.CollectionSchema },
                { name: collectionItem_model_1.default.modelName, schema: collectionItem_model_1.CollectionItemSchema },
                { name: quote_model_1.default.modelName, schema: quote_model_1.QuoteSchema },
            ]),
            cache_module_1.CacheModule,
        ],
        controllers: [collections_controller_1.CollectionsController],
        providers: [collections_service_1.CollectionsService],
        exports: [collections_service_1.CollectionsService],
    })
], CollectionsModule);
//# sourceMappingURL=collections.module.js.map