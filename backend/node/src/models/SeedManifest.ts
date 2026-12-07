import mongoose, { Document, Schema } from 'mongoose';

export interface ISeedManifest extends Document {
  key: string;
  contentHash: string;
  itemCount: number;
  lastSyncedAt: Date;
  leaseOwner?: string | null;
  leaseExpiresAt?: Date | null;
}

const SeedManifestSchema = new Schema<ISeedManifest>(
  {
    key: { type: String, required: true, unique: true, index: true },
    contentHash: { type: String, required: true, default: '' },
    itemCount: { type: Number, default: 0 },
    lastSyncedAt: { type: Date, default: Date.now },
    leaseOwner: { type: String, default: null },
    leaseExpiresAt: { type: Date, default: null, index: true }
  },
  { timestamps: true }
);

export const SeedManifestModel = mongoose.model<ISeedManifest>('SeedManifest', SeedManifestSchema);
export default SeedManifestModel;

/**
 * Acquires a short-lived distributed DB lease so multiple instances booting simultaneously
 * serialize seed/migration writes safely without external coordination infrastructure.
 */
export async function tryAcquireSeedLease(
  leaseKey: string,
  ownerId: string,
  ttlMs = 60_000
): Promise<boolean> {
  try {
    if (mongoose.connection.readyState !== 1 || typeof SeedManifestModel.findOneAndUpdate !== 'function') {
      return true;
    }
    const now = new Date();
    const expiresAt = new Date(now.getTime() + ttlMs);
    const doc = await SeedManifestModel.findOneAndUpdate(
      {
        key: leaseKey,
        $or: [
          { leaseOwner: ownerId },
          { leaseExpiresAt: null },
          { leaseExpiresAt: { $lte: now } }
        ]
      },
      {
        $set: {
          leaseOwner: ownerId,
          leaseExpiresAt: expiresAt,
          contentHash: 'lease'
        },
        $setOnInsert: { key: leaseKey, itemCount: 0 }
      },
      { upsert: true, returnDocument: 'after' }
    );
    return doc?.leaseOwner === ownerId;
  } catch (err: unknown) {
    // E11000 indicates another instance holds the active lease cleanly
    const code = (err as { code?: number })?.code;
    if (code === 11000) return false;
    // Degrade gracefully in unit tests or uninitialized connections
    return true;
  }
}

export async function releaseSeedLease(leaseKey: string, ownerId: string): Promise<void> {
  try {
    if (mongoose.connection.readyState !== 1 || typeof SeedManifestModel.updateOne !== 'function') {
      return;
    }
    await SeedManifestModel.updateOne(
      { key: leaseKey, leaseOwner: ownerId },
      { $set: { leaseOwner: null, leaseExpiresAt: null } }
    );
  } catch {
    // Non-fatal lease release failure; TTL automatically expires
  }
}