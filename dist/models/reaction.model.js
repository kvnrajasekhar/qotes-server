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
exports.REACTION_TYPES = exports.ReactionSchema = void 0;
const mongoose_1 = __importStar(require("mongoose"));
const REACTION_TYPES = ['insightful', 'empowering', 'resonant', 'artistic', 'clap'];
exports.REACTION_TYPES = REACTION_TYPES;
const ReactionSchema = new mongoose_1.Schema({
    quote: { type: mongoose_1.Schema.Types.ObjectId, ref: 'Quote', required: true },
    user: { type: mongoose_1.Schema.Types.ObjectId, ref: 'User', required: true },
    type: {
        type: String,
        enum: REACTION_TYPES,
        required: true,
    },
    createdAt: { type: Date, default: Date.now },
});
exports.ReactionSchema = ReactionSchema;
ReactionSchema.index({ quote: 1, user: 1 }, { unique: true });
ReactionSchema.index({ quote: 1, user: 1, createdAt: -1 });
ReactionSchema.index({ quote: 1, type: 1, createdAt: -1, _id: -1 });
ReactionSchema.index({ quote: 1, createdAt: -1, _id: -1 });
const Reaction = mongoose_1.default.model('Reaction', ReactionSchema);
exports.default = Reaction;
//# sourceMappingURL=reaction.model.js.map