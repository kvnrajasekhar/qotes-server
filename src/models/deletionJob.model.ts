import { Schema, Types } from 'mongoose';

export interface IDeletionJob {
  _id: Types.ObjectId;
  kind: 'USER' | 'QUOTE' | 'ECHO' | 'COMMENT';
  targetId: Types.ObjectId;
  phase: number;
  cursor?: Types.ObjectId;
  dueAt: Date;
  attempts: number;
  createdAt: Date;
  failedAttempts: number;
  lastFailureAt?: Date;
  completedAt?: Date;
  avatarUrl?: string;
}

export const DeletionJobSchema = new Schema<IDeletionJob>({
  kind: { type: String, enum: ['USER', 'QUOTE', 'ECHO', 'COMMENT'], required: true },
  targetId: { type: Schema.Types.ObjectId, required: true },
  phase: { type: Number, default: 0 },
  cursor: Schema.Types.ObjectId,
  dueAt: { type: Date, default: Date.now },
  attempts: { type: Number, default: 0 },
  createdAt: { type: Date, default: Date.now },
  failedAttempts: { type: Number, default: 0 },
  lastFailureAt: Date,
  completedAt: Date,
  avatarUrl: String,
});
DeletionJobSchema.index({ kind: 1, targetId: 1 }, { unique: true });
DeletionJobSchema.index({ completedAt: 1, dueAt: 1, _id: 1 });
DeletionJobSchema.index({ completedAt: 1 }, { expireAfterSeconds: 604800 });
