import mongoose, { Schema, Document } from 'mongoose';

interface ICollection extends Document {
  owner: mongoose.Types.ObjectId;
  name: string;
  description: string;
  isPrivate: boolean;
  isDefault: boolean;
  createdAt: Date;
}

const CollectionSchema = new Schema<ICollection>({
  _id: { type: Schema.Types.ObjectId, auto: true },
  owner: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  name: { type: String, required: true },
  description: { type: String, default: '' },
  isPrivate: { type: Boolean, default: false },
  isDefault: { type: Boolean, default: false },
  createdAt: { type: Date, default: Date.now },
});

CollectionSchema.index({ owner: 1, createdAt: -1 });
CollectionSchema.index({ owner: 1, isPrivate: 1, createdAt: -1 });
CollectionSchema.index(
  { owner: 1 },
  {
    name: 'one_default_collection_per_owner',
    unique: true,
    partialFilterExpression: { isDefault: true },
  }
);

const Collection = mongoose.model<ICollection>('Collection', CollectionSchema);
export default Collection;
export { CollectionSchema, ICollection };
