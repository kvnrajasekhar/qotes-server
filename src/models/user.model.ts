import mongoose, { Schema, Document } from 'mongoose';

interface IUserStats {
  followerCount: number;
  followingCount: number;
  quoteCount: number;
}

interface IUserPreferences {
  categories: string[];
  hashtags: string[];
  authors: string[];
}

interface IUser extends Document {
  username: string;
  email: string;
  password: string;
  credentialVersion: number;
  firstName?: string;
  lastName?: string;
  bio: string;
  avatarUrl: string;
  stats: IUserStats;
  preferences: IUserPreferences;
  isBanned: boolean;
  deletionRequestedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const UserSchema = new Schema<IUser>(
  {
    username: {
      type: String,
      required: true,
      unique: true,
    },
    email: {
      type: String,
      required: true,
      unique: true,
    },
    password: {
      type: String,
      required: true,
      select: false,
    },
    credentialVersion: { type: Number, default: 0, select: false },
    firstName: { type: String },
    lastName: { type: String },
    bio: { type: String, default: '' },
    avatarUrl: { type: String, default: '' },
    stats: {
      followerCount: { type: Number, default: 0 },
      followingCount: { type: Number, default: 0 },
      quoteCount: { type: Number, default: 0 },
    },
    preferences: {
      categories: { type: [String], default: [] },
      hashtags: { type: [String], default: [] },
      authors: { type: [String], default: [] },
    },
    isBanned: { type: Boolean, default: false },
    deletionRequestedAt: Date,
  },
  {
    timestamps: true,
  }
);

UserSchema.index({ username: 1, email: 1 });
UserSchema.index({ createdAt: -1 });
UserSchema.index({ isBanned: 1, createdAt: -1 });
UserSchema.index({ 'stats.followerCount': -1, createdAt: -1 });
UserSchema.index({ 'stats.quoteCount': -1, createdAt: -1 });

const User = mongoose.model<IUser>('User', UserSchema);
export default User;
export { UserSchema, IUser, IUserStats, IUserPreferences };
