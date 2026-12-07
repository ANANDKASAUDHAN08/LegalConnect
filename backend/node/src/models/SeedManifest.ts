import mongoose, { Document, Schema } from 'mongoose';

export interface ISeedManifest extends Document {
  key: string;
  contentHash: string;
  itemCount: number;
  lastSyncedAt: Date;
}

const SeedManifestSchema = new Schema<ISeedManifest>(
  {
    key: { type: String, required: true, unique: true, index: true },
    contentHash: { type: String, required: true },
    itemCount: { type: Number, default: 0 },
    lastSyncedAt: { type: Date, default: Date.now }
  },
  { timestamps: true }
);

export const SeedManifestModel = mongoose.model<ISeedManifest>('SeedManifest', SeedManifestSchema);
export default SeedManifestModel;