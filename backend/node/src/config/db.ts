import mongoose, { Schema } from 'mongoose';
import '../models/BareAct';
import '../models/Lawyer';
import '../models/LegalResource';
import '../models/Notification';
import '../models/NotificationPreference';
import '../models/StatutoryRight';
import '../models/EmergencyScenario';
import '../models/JudicialDecision';
import '../models/DiagnosticCrisis';
import '../models/DiagnosticRule';
import '../models/PracticeArea';
import '../models/Faq';
import '../models/LegalTemplate';
import '../models/IngestionLog';
import '../models/SeedManifest';
import '../models/RightsTelemetryLog';
import '../models/ContentEditLog';
import '../models/ContactTicket';
import '../models/CustomTemplate';
import '../models/Draft';
import '../models/HelpCategory';
import '../models/HelpHelpline';
import '../models/HelpRoadmap';
import '../models/PracticeSearchLog';
import '../models/RightProposal';
import '../models/SavedCasePack';

const ALL_MODEL_NAMES = [
  'BareAct', 'Section', 'Lawyer', 'LegalResource', 'Notification',
  'NotificationPreference', 'StatutoryRight', 'EmergencyScenario',
  'JudicialDecision', 'DiagnosticCrisis', 'DiagnosticRule', 'PracticeArea',
  'Faq', 'LegalTemplate', 'IngestionLog', 'SeedManifest', 'RightsTelemetryLog',
  'ContentEditLog', 'ContactTicket', 'CustomTemplate', 'Draft',
  'HelpCategory', 'HelpHelpline', 'HelpRoadmap', 'PracticeSearchLog',
  'RightProposal', 'SavedCasePack'
] as const;

let slowQueryPluginRegistered = false;
let connectionListenersRegistered = false;

function registerSlowQueryMonitor(): void {
  if (slowQueryPluginRegistered) return;
  slowQueryPluginRegistered = true;

  const thresholdMs = Number(process.env.MONGO_SLOW_QUERY_MS) || 250;
  if (thresholdMs <= 0) return;

  const slowPlugin = (schema: Schema) => {
    const startMap = new WeakMap<object, number>();
    const queryOps = ['find', 'findOne', 'findOneAndUpdate', 'countDocuments'] as const;

    for (const op of queryOps) {
      schema.pre(op, function () {
        startMap.set(this, Date.now());
      });
      schema.post(op, function () {
        const startedAt = startMap.get(this);
        if (!startedAt) return;
        const duration = Date.now() - startedAt;
        if (duration >= thresholdMs) {
          const modelName = (this as { model?: { modelName?: string } }).model?.modelName || 'UnknownModel';
          console.warn(`🐢 [DB Slow Query] ${modelName}.${op} took ${duration}ms (threshold ${thresholdMs}ms)`);
        }
      });
    }

    schema.pre('aggregate', function () {
      startMap.set(this, Date.now());
    });
    schema.post('aggregate', function () {
      try {
        const startedAt = startMap.get(this);
        if (!startedAt) return;
        const duration = Date.now() - startedAt;
        if (duration >= thresholdMs) {
          const agg = this as { _model?: { modelName?: string }; model?: () => { modelName?: string } };
          const modelName = agg._model?.modelName || agg.model?.()?.modelName || 'Aggregate';
          console.warn(`🐢 [DB Slow Aggregate] ${modelName}.aggregate took ${duration}ms (threshold ${thresholdMs}ms)`);
        }
      } catch {
        // Never allow instrumentation to break query results
      }
    });
  };

  mongoose.plugin(slowPlugin);
}

function registerConnectionLifecycleListeners(): void {
  if (connectionListenersRegistered) return;
  connectionListenersRegistered = true;

  mongoose.connection.on('error', (err) => {
    console.error('❌ MongoDB runtime connection error:', err?.message || err);
  });
  mongoose.connection.on('disconnected', () => {
    console.warn('⚠️ MongoDB disconnected — awaiting driver reconnect.');
  });
  mongoose.connection.on('reconnected', () => {
    console.log('✅ MongoDB connection re-established.');
  });
}

export const INDEX_RECONCILE_MANIFEST_KEY = 'dbMigration:uniqueIndexes_v2';
export const SECTION_RECONCILE_MANIFEST_KEY = 'dbMigration:uniqueSectionIndex_v2';

/** Helper to drop a legacy non-unique index when a unique constraint has superseded it. */
async function dropIndexIfNonUnique(
  collection: { indexes: () => Promise<Array<{ name?: string; unique?: boolean; partialFilterExpression?: unknown }>>; dropIndex: (name: string) => Promise<unknown> },
  indexName: string,
  requirePartialFilter = false
): Promise<boolean> {
  const indexes = await collection.indexes();
  const existing = indexes.find(idx => idx.name === indexName);
  if (!existing) return false;
  const matchesConstraint = Boolean(existing.unique) && (!requirePartialFilter || Boolean(existing.partialFilterExpression));
  if (matchesConstraint) return false;
  await collection.dropIndex(indexName);
  return true;
}

/** Delete ObjectIds in bounded chunks to avoid oversized deleteMany payloads. */
async function deleteIdsInBatches(model: mongoose.Model<any>, ids: unknown[], batchSize = 1000): Promise<number> {
  let deleted = 0;
  for (let i = 0; i < ids.length; i += batchSize) {
    const chunk = ids.slice(i, i + batchSize);
    if (chunk.length === 0) continue;
    const res = await model.deleteMany({ _id: { $in: chunk } });
    deleted += res.deletedCount || 0;
  }
  return deleted;
}

/**
 * Deduplicates lightweight collections (PracticeSearchLog, Lawyer.email) prior to index creation.
 */
export async function reconcileLightIndexes(
  connection: mongoose.Connection = mongoose.connection,
  force = false
): Promise<boolean> {
  if (connection.readyState !== 1) return false;

  const SeedManifest = connection.model('SeedManifest');
  if (!force) {
    const done = await SeedManifest.findOne({ key: INDEX_RECONCILE_MANIFEST_KEY }).lean().catch(() => null);
    if (done) return false;
  }

  let allSucceeded = true;

  // 1. PracticeSearchLog.query -> merge counts & drop legacy non-unique query_1
  try {
    const PracticeSearchLog = connection.model('PracticeSearchLog');
    const dupLogs = await PracticeSearchLog.aggregate<{
      _id: string;
      ids: unknown[];
      totalCount: number;
      maxLastSeen: Date;
    }>([
      { $match: { query: { $type: 'string', $gt: '' } } },
      { $sort: { createdAt: 1, _id: 1 } },
      {
        $group: {
          _id: { $toLower: { $trim: { input: '$query' } } },
          ids: { $push: '$_id' },
          totalCount: { $sum: { $ifNull: ['$count', 1] } },
          maxLastSeen: { $max: { $ifNull: ['$lastSeen', '$updatedAt'] } }
        }
      },
      { $match: { $expr: { $gt: [{ $size: '$ids' }, 1] } } }
    ]);

    const removeIds: unknown[] = [];
    for (const grp of dupLogs) {
      const [keepId, ...extraIds] = grp.ids;
      await PracticeSearchLog.updateOne(
        { _id: keepId },
        { $set: { query: grp._id, count: grp.totalCount, lastSeen: grp.maxLastSeen || new Date() } }
      );
      removeIds.push(...extraIds);
    }
    if (removeIds.length > 0) {
      const removed = await deleteIdsInBatches(PracticeSearchLog, removeIds);
      console.log(`🧹 [DB Reconcile] Merged ${dupLogs.length} duplicate PracticeSearchLog groups (-${removed} docs).`);
    }
    if (await dropIndexIfNonUnique(PracticeSearchLog.collection, 'query_1')) {
      console.log('🔧 [DB Reconcile] Dropped legacy non-unique PracticeSearchLog query_1 index.');
    }
  } catch (err: unknown) {
    allSucceeded = false;
    console.warn('⚠️ [DB Reconcile] PracticeSearchLog reconciliation warning:', err instanceof Error ? err.message : err);
  }

  // 2. Lawyer.email -> preserve verified/highest-rated profile, remove duplicate copies, upgrade email_1
  try {
    const Lawyer = connection.model('Lawyer');
    const dupLawyers = await Lawyer.aggregate<{ _id: string; ids: unknown[] }>([
      { $match: { email: { $type: 'string', $gt: '' } } },
      { $sort: { isVerified: -1, rating: -1, _id: 1 } },
      {
        $group: {
          _id: { $toLower: { $trim: { input: '$email' } } },
          ids: { $push: '$_id' }
        }
      },
      { $match: { $expr: { $gt: [{ $size: '$ids' }, 1] } } }
    ]);

    const removeIds = dupLawyers.flatMap(grp => grp.ids.slice(1));
    if (removeIds.length > 0) {
      const removed = await deleteIdsInBatches(Lawyer, removeIds);
      console.log(`🧹 [DB Reconcile] Removed ${removed} duplicate Lawyer email profile(s).`);
    }
    if (await dropIndexIfNonUnique(Lawyer.collection, 'email_1', true)) {
      console.log('🔧 [DB Reconcile] Dropped legacy Lawyer email_1 index for partial-unique upgrade.');
    }
  } catch (err: unknown) {
    allSucceeded = false;
    console.warn('⚠️ [DB Reconcile] Lawyer email reconciliation warning:', err instanceof Error ? err.message : err);
  }

  if (allSucceeded) {
    await SeedManifest.updateOne(
      { key: INDEX_RECONCILE_MANIFEST_KEY },
      { $set: { contentHash: 'v2', lastSyncedAt: new Date() } },
      { upsert: true }
    ).catch(() => { });
  }

  return allSucceeded;
}

/**
 * Deduplicates legacy Section copies in bounded act batches (Atlas M0-safe: zero allowDiskUse)
 * and enforces the unique { actShortName, section_number } index.
 */
export async function reconcileSectionUniqueIndex(
  connection: mongoose.Connection = mongoose.connection,
  force = false
): Promise<boolean> {
  if (connection.readyState !== 1) return false;

  const SeedManifest = connection.model('SeedManifest');
  if (!force) {
    const done = await SeedManifest.findOne({ key: SECTION_RECONCILE_MANIFEST_KEY }).lean().catch(() => null);
    if (done) return false;
  }

  let succeeded = true;
  try {
    const Section = connection.model('Section');
    const actShortNames = typeof Section.distinct === 'function'
      ? (await Section.distinct('actShortName') as string[]).filter(Boolean)
      : [];

    const actBatches: Array<string[] | null> = [];
    if (actShortNames.length > 0) {
      const ACT_CHUNK = 25;
      for (let i = 0; i < actShortNames.length; i += ACT_CHUNK) {
        actBatches.push(actShortNames.slice(i, i + ACT_CHUNK));
      }
    } else {
      actBatches.push(null);
    }

    let totalRemoved = 0;
    let duplicateGroups = 0;

    for (const batch of actBatches) {
      const pipeline: mongoose.PipelineStage[] = [];
      if (batch) {
        pipeline.push({ $match: { actShortName: { $in: batch } } });
      }
      pipeline.push(
        {
          $project: {
            actShortName: 1,
            section_number: 1,
            hasHi: {
              $cond: [
                { $and: [{ $ne: ['$content_hi', null] }, { $ne: ['$content_hi', ''] }] },
                1,
                0
              ]
            }
          }
        },
        { $sort: { hasHi: -1, _id: 1 } },
        {
          $group: {
            _id: { actShortName: '$actShortName', section_number: '$section_number' },
            ids: { $push: '$_id' }
          }
        },
        { $match: { $expr: { $gt: [{ $size: '$ids' }, 1] } } }
      );

      const dupSections = await Section.aggregate<{ _id: { actShortName: string; section_number: string }; ids: unknown[] }>(pipeline);
      const removeIds: unknown[] = [];
      for (const grp of dupSections) {
        duplicateGroups++;
        for (let i = 1; i < grp.ids.length; i++) {
          removeIds.push(grp.ids[i]);
        }
      }
      if (removeIds.length > 0) {
        totalRemoved += await deleteIdsInBatches(Section, removeIds);
      }
    }

    if (totalRemoved > 0) {
      console.log(`🧹 [DB Reconcile] Removed ${totalRemoved} redundant duplicate Section row(s) across ${duplicateGroups} sections.`);
    }
    if (await dropIndexIfNonUnique(Section.collection, 'actShortName_1_section_number_1')) {
      console.log('🔧 [DB Reconcile] Dropped legacy non-unique Section compound index.');
    }
    if (typeof Section.createIndexes === 'function') {
      await Section.createIndexes();
    }
  } catch (err: unknown) {
    succeeded = false;
    console.warn('⚠️ [DB Reconcile] Section reconciliation warning:', err instanceof Error ? err.message : err);
  }

  if (succeeded) {
    await SeedManifest.updateOne(
      { key: SECTION_RECONCILE_MANIFEST_KEY },
      { $set: { contentHash: 'v2', lastSyncedAt: new Date() } },
      { upsert: true }
    ).catch(() => { });
  }

  return succeeded;
}

/** Convenience wrapper running both light and Section index reconciliations. */
export async function reconcileUniqueIndexes(
  connection: mongoose.Connection = mongoose.connection,
  force = false
): Promise<boolean> {
  const lightOk = await reconcileLightIndexes(connection, force);
  const sectionOk = await reconcileSectionUniqueIndex(connection, force);
  return lightOk && sectionOk;
}

export const connectDB = async () => {
  const uri = process.env.MONGODB_URI || process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/legalconnect_db';

  mongoose.set('strictQuery', true);
  registerSlowQueryMonitor();
  registerConnectionLifecycleListeners();

  const hostLabel = uri.includes('@') ? uri.split('@').pop() : uri;
  const maxAttempts = 3;
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      console.log(`Connecting to MongoDB at: ${hostLabel} (attempt ${attempt}/${maxAttempts})...`);

      const conn = await mongoose.connect(uri, {
        maxPoolSize: 10,
        minPoolSize: 2,
        serverSelectionTimeoutMS: 5000,
        connectTimeoutMS: 10000,
        socketTimeoutMS: 45000,
        heartbeatFrequencyMS: 10000
      } as mongoose.ConnectOptions);

      console.log(`✅ MongoDB Connected successfully to host: ${conn.connection.host}`);

      await reconcileLightIndexes(conn.connection);

      // Build/verify fast model indexes immediately; Section reconciliation runs right after markCatalogReady()
      const fastModels = ALL_MODEL_NAMES.filter(name => name !== 'Section');
      let needsConflictRecovery = false;
      const runFastCreateIndexes = async () => {
        needsConflictRecovery = false;
        await Promise.all(
          fastModels.map(async (name) => {
            try {
              await conn.connection.model(name).createIndexes();
            } catch (idxErr: unknown) {
              const code = (idxErr as { code?: number })?.code;
              if (code === 85 || code === 86 || code === 11000) {
                needsConflictRecovery = true;
              }
              const msg = idxErr instanceof Error ? idxErr.message : String(idxErr);
              console.warn(`⚠️ [DB Indexes] Index verification warning for ${name}: ${msg}`);
            }
          })
        );
      };

      await runFastCreateIndexes();
      if (needsConflictRecovery) {
        console.log('🔄 [DB Indexes] Running forced light index reconciliation after conflict detection...');
        await reconcileLightIndexes(conn.connection, true);
        await runFastCreateIndexes();
      }
      console.log(`✅ MongoDB Indexes verified across ${fastModels.length} core Legal Knowledge models.`);
      return conn;
    } catch (error: unknown) {
      lastError = error;
      const msg = error instanceof Error ? error.message : String(error);
      console.error(`❌ MongoDB Connection Attempt ${attempt}/${maxAttempts} failed: ${msg}`);
      if (attempt < maxAttempts) {
        await new Promise(resolve => setTimeout(resolve, attempt * 2000));
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error('Failed to connect to MongoDB');
};