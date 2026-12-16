import mongoose, { Schema, Document } from 'mongoose';

interface IQuote extends Document {
  text: string;
  author: string;
  creator?: mongoose.Types.ObjectId;
  category?: string;
  hashtags: string[];
  likes: number;
  saves: number;
  requotes: number;
  commentsCount: number;
  reactions: Map<string, number>;
  isRequote: boolean;
  parentQuoteId?: mongoose.Types.ObjectId;
  isHiddenBySystem: boolean;
  isHiddenByModerator: boolean;
  deletionRequestedAt?: Date;
  deletionMode?: 'REMOVE' | 'RETAIN';
  deletionRevision?: number;
  createdAt: Date;
}

const QuoteSchema = new Schema<IQuote>({
  _id: { type: Schema.Types.ObjectId, auto: true },
  text: {
    type: String,
    required(this: IQuote) {
      return !this.isRequote;
    },
  },
  author: { type: String, default: 'Anonymous' },
  creator: { type: Schema.Types.ObjectId, ref: 'User' },
  category: { type: String },
  hashtags: [{ type: String }],
  likes: { type: Number, default: 0 },
  saves: { type: Number, default: 0 },
  requotes: { type: Number, default: 0 },
  commentsCount: { type: Number, default: 0 },
  reactions: { type: Map, of: Number, default: {} },
  isRequote: { type: Boolean, default: false },
  parentQuoteId: { type: Schema.Types.ObjectId, ref: 'Quote', index: true },
  isHiddenBySystem: { type: Boolean, default: false },
  isHiddenByModerator: { type: Boolean, default: false, select: false },
  deletionRequestedAt: Date,
  deletionMode: { type: String, enum: ['REMOVE', 'RETAIN'], select: false },
  deletionRevision: { type: Number, default: 0, select: false },
  createdAt: { type: Date, default: Date.now },
});

QuoteSchema.index({ creator: 1, createdAt: -1, _id: -1 });
QuoteSchema.index({ creator: 1, deletionMode: 1 });
QuoteSchema.index({ parentQuoteId: 1, _id: 1 });
QuoteSchema.index({ createdAt: -1 });
QuoteSchema.index({ createdAt: -1, _id: -1 });
QuoteSchema.index({ category: 1, createdAt: -1 });
QuoteSchema.index({ isRequote: 1 });
QuoteSchema.index({ hashtags: 1, createdAt: -1 });
QuoteSchema.index(
  { creator: 1, parentQuoteId: 1 },
  { unique: true, partialFilterExpression: { isRequote: true } }
);

QuoteSchema.set('toJSON', {
  transform: (_document, result) => {
    delete (result as unknown as Record<string, unknown>).imageUrl;
    return result;
  },
});

const Quote = mongoose.model<IQuote>('Quote', QuoteSchema);
export default Quote;
export { QuoteSchema, IQuote };
