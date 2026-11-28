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
exports.QuoteSchema = void 0;
const mongoose_1 = __importStar(require("mongoose"));
const QuoteSchema = new mongoose_1.Schema({
    _id: { type: mongoose_1.Schema.Types.ObjectId, auto: true },
    text: {
        type: String,
        required() {
            return !this.isRequote;
        },
    },
    author: { type: String, default: 'Anonymous' },
    creator: { type: mongoose_1.Schema.Types.ObjectId, ref: 'User' },
    category: { type: String },
    hashtags: [{ type: String }],
    likes: { type: Number, default: 0 },
    saves: { type: Number, default: 0 },
    requotes: { type: Number, default: 0 },
    reactions: { type: Map, of: Number, default: {} },
    isRequote: { type: Boolean, default: false },
    parentQuoteId: { type: mongoose_1.Schema.Types.ObjectId, ref: 'Quote', index: true },
    isHiddenBySystem: { type: Boolean, default: false },
    createdAt: { type: Date, default: Date.now },
});
exports.QuoteSchema = QuoteSchema;
QuoteSchema.index({ creator: 1, createdAt: -1 });
QuoteSchema.index({ createdAt: -1 });
QuoteSchema.index({ createdAt: -1, _id: -1 });
QuoteSchema.index({ category: 1, createdAt: -1 });
QuoteSchema.index({ isRequote: 1 });
QuoteSchema.index({ hashtags: 1, createdAt: -1 });
QuoteSchema.index({ creator: 1, parentQuoteId: 1 }, { unique: true, partialFilterExpression: { isRequote: true } });
QuoteSchema.set('toJSON', {
    transform: (_document, result) => {
        delete result.imageUrl;
        return result;
    },
});
const Quote = mongoose_1.default.model('Quote', QuoteSchema);
exports.default = Quote;
//# sourceMappingURL=quote.model.js.map