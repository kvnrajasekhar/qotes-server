import { Schema, model, Types } from 'mongoose';

interface IReactionToggle {
  user: Types.ObjectId;
  quote: Types.ObjectId;
  key: string;
  type: string;
  response: Record<string, unknown>;
}

const ReactionToggleSchema = new Schema<IReactionToggle>(
  {
    user: { type: Schema.Types.ObjectId, required: true },
    quote: { type: Schema.Types.ObjectId, required: true },
    key: { type: String, required: true },
    type: { type: String, required: true },
    response: { type: Schema.Types.Mixed, required: true },
  },
  { timestamps: true }
);
ReactionToggleSchema.index({ user: 1, quote: 1, key: 1 }, { unique: true });
ReactionToggleSchema.index({ quote: 1 });

export default model<IReactionToggle>('ReactionToggle', ReactionToggleSchema);
export { ReactionToggleSchema, IReactionToggle };
