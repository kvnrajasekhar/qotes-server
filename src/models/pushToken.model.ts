import mongoose, { Schema, Document } from 'mongoose';

export type PushPlatform = 'android' | 'ios';

interface IPushToken extends Document {
  user: mongoose.Types.ObjectId;
  token: string;
  platform: PushPlatform;
  createdAt: Date;
  updatedAt: Date;
}

const PushTokenSchema = new Schema<IPushToken>(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    token: { type: String, required: true, unique: true },
    platform: { type: String, enum: ['android', 'ios'], required: true },
  },
  { timestamps: true }
);

PushTokenSchema.index({ user: 1, token: 1 });

const PushToken = mongoose.model<IPushToken>('PushToken', PushTokenSchema);
export default PushToken;
export { PushTokenSchema, IPushToken };
