import { model, Schema, Types } from 'mongoose';

export interface IModerationAction {
  actor: Types.ObjectId;
  caseId: Types.ObjectId;
  targetId: Types.ObjectId;
  targetType: string;
  action: string;
  reason: string;
  createdAt: Date;
}
export const ModerationActionSchema = new Schema<IModerationAction>({
  actor: { type: Schema.Types.ObjectId, required: true },
  caseId: { type: Schema.Types.ObjectId, required: true },
  targetId: { type: Schema.Types.ObjectId, required: true },
  targetType: { type: String, enum: ['QUOTE', 'USER', 'COMMENT'], required: true },
  action: {
    type: String,
    enum: [
      'DISMISS',
      'HIDE_QUOTE',
      'RESTORE_QUOTE',
      'REMOVE_COMMENT',
      'SUSPEND_USER',
      'RESTORE_USER',
    ],
    required: true,
  },
  reason: { type: String, required: true, maxlength: 2000 },
  createdAt: { type: Date, default: Date.now },
});
ModerationActionSchema.index({ caseId: 1, _id: -1 });
export default model<IModerationAction>('ModerationAction', ModerationActionSchema);
