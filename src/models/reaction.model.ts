import mongoose, { Schema, Document } from 'mongoose';

const REACTION_TYPES = ['insightful', 'empowering', 'resonant', 'artistic', 'clap'] as const;

type ReactionType = (typeof REACTION_TYPES)[number];

interface IReaction extends Document {
  quote: mongoose.Types.ObjectId;
  user: mongoose.Types.ObjectId;
  type: ReactionType;
  createdAt: Date;
}

const ReactionSchema = new Schema<IReaction>({
  quote: { type: Schema.Types.ObjectId, ref: 'Quote', required: true },
  user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  type: {
    type: String,
    enum: REACTION_TYPES,
    required: true,
  },
  createdAt: { type: Date, default: Date.now },
});

ReactionSchema.index({ quote: 1, user: 1 }, { unique: true });
ReactionSchema.index({ user: 1 });
ReactionSchema.index({ quote: 1, user: 1, createdAt: -1 });
ReactionSchema.index({ quote: 1, type: 1, createdAt: -1, _id: -1 });
ReactionSchema.index({ quote: 1, createdAt: -1, _id: -1 });

const Reaction = mongoose.model<IReaction>('Reaction', ReactionSchema);
export default Reaction;
export { ReactionSchema, IReaction, ReactionType, REACTION_TYPES };
