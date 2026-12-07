import { Router, Request, Response } from 'express';
import { AnyBulkWriteOperation, QueryFilter, Types } from 'mongoose';
import { asyncHandler } from '../../utils/asyncHandler';
import { resolveAuditActor } from '../../middlewares/auth';
import PracticeAreaModel, { IPracticeArea } from '../../models/PracticeArea';
import ContentEditLogModel, { IContentEditLog } from '../../models/ContentEditLog';
import Lawyer from '../../models/Lawyer';
import JudicialDecision, { IJudicialDecision } from '../../models/JudicialDecision';
import PracticeSearchLog from '../../models/PracticeSearchLog';
import Notification from '../../models/Notification';
import { escapeRegex } from '../../utils/escapeRegex';
import { DEFAULT_PRACTICE_AREA_ALIASES } from '../../data/defaultPracticeAliases';
import {
  AdvocateStats,
  LeanPracticeArea,
  ResolvedBareActSummary,
  SpecCountMap,
  invalidatePracticeAreaCache,
  buildSpecCountMap,
  resolveAreaStats,
  buildAliasRegex,
  resolveBareActs,
  countLandmarksForAreas,
  pickPracticeAreaFields,
  computeAreaCompletenessScore,
  slugifyPracticeAreaId
} from '../../services/practiceAreaService';
import {
  AdminPracticeAreaAggregateResult,
  AdminPracticeAreaFacetSummary,
  buildAdminPracticeAreasPipeline
} from '../../services/practiceAreaQueryBuilder';

const router = Router();

const buildAreaQuery = (id: string) => {
  const isObjectId = /^[0-9a-fA-F]{24}$/.test(id);
  return isObjectId ? { $or: [{ id }, { _id: id }] } : { id };
};

type BulkOp = AnyBulkWriteOperation<IPracticeArea>;
type AuditLogPayload = Pick<
  IContentEditLog,
  'entityType' | 'entityId' | 'editedBy' | 'editedAt' | 'fieldChanged' | 'previousValue' | 'newValue' | 'version' | 'changeNote'
>;
type AreaLike = Partial<LeanPracticeArea> & { id?: string; name?: string; sortOrder?: number; version?: number };

interface EnrichedAdminArea extends LeanPracticeArea {
  isPublished: boolean;
  isSensitive: boolean;
  healthScore: number;
  advocateCount: number;
  verifiedCount: number;
  avgExperience: number;
  avgRating: number;
  feeRange: { min: number; median: number; max: number };
  topCities: { city: string; count: number }[];
  availableCount: number;
  alertSubscriptionsCount: number;
}

type AggregatedAdminArea = LeanPracticeArea & {
  isPublished: boolean;
  isSensitive: boolean;
  healthScore: number;
  alertSubscriptionsCount: number;
};

interface FeaturedLawyerSummary {
  _id?: unknown;
  name?: string;
  city?: string;
  rating?: number;
  experience?: number;
  consultationFee?: number;
  avatarUrl?: string;
  isVerified?: boolean;
  specializations?: string[];
  languagesSpoken?: string[];
  isAvailable?: boolean;
}

/**
 * Normalizes a value for audit comparison: strips Mongo metadata (_id, __v),
 * drops empty strings / nulls / empty arrays, trims strings and sorts object keys.
 * Prevents false-positive audit entries when content is semantically unchanged.
 */
const normalizeForAudit = (input: unknown): unknown => {
  let val: unknown = input;
  if (val === null || val === undefined) return undefined;
  if (typeof val === 'object' && val !== null && 'toObject' in val && typeof (val as { toObject: () => unknown }).toObject === 'function') {
    val = (val as { toObject: () => unknown }).toObject();
  }
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'object' && val !== null) {
    const objMeta = val as { _bsontype?: string; constructor?: { name?: string } };
    if (objMeta._bsontype === 'ObjectId' || objMeta.constructor?.name === 'ObjectId') return String(val);
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    return trimmed === '' ? undefined : trimmed;
  }
  if (Array.isArray(val)) {
    const arr = val.map(normalizeForAudit).filter(v => v !== undefined);
    return arr.length ? arr : undefined;
  }
  if (typeof val === 'object' && val !== null) {
    const record = val as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      if (key === '_id' || key === '__v') continue;
      const normalized = normalizeForAudit(record[key]);
      if (normalized !== undefined) out[key] = normalized;
    }
    return Object.keys(out).length ? out : undefined;
  }
  return val;
};

const recordSingleFieldAudit = async (
  req: Request,
  area: { id: string; version?: number },
  fieldChanged: string,
  previousValue: unknown,
  newValue: unknown,
  changeNote: string
) => {
  const prev = normalizeForAudit(previousValue);
  const next = normalizeForAudit(newValue);
  if (JSON.stringify(prev) === JSON.stringify(next)) return;
  const nextVersion = (area.version || 1) + 1;
  area.version = nextVersion;
  await ContentEditLogModel.create({
    entityType: 'PracticeArea',
    entityId: area.id,
    editedBy: resolveAuditActor(req),
    editedAt: new Date(),
    fieldChanged,
    previousValue: prev ?? null,
    newValue: next ?? null,
    version: nextVersion,
    changeNote
  }).catch(err => {
    console.warn('[adminPracticeAreasRoutes] Single-field audit log failed:', err);
  });
};

const compareBySortOrder = (a: AreaLike, b: AreaLike, dir: 1 | -1): number => {
  const orderA = a.sortOrder || 0;
  const orderB = b.sortOrder || 0;
  if (orderA > 0 && orderB === 0) return -1;
  if (orderA === 0 && orderB > 0) return 1;
  if (orderA > 0 && orderB > 0 && orderA !== orderB) {
    return dir === 1 ? orderA - orderB : orderB - orderA;
  }
  const nameA = String(a.name || '');
  const nameB = String(b.name || '');
  return dir === 1 ? nameA.localeCompare(nameB) : nameB.localeCompare(nameA);
};

// ─── 1a. GET /api/admin/practice-areas/lookup — Lightweight full-catalog index ───
router.get(
  '/practice-areas/lookup',
  asyncHandler(async (_req: Request, res: Response) => {
    const raw = await PracticeAreaModel.find({}, 'id name category icon aliases sortOrder')
      .lean<Pick<LeanPracticeArea, 'id' | 'name' | 'category' | 'icon' | 'aliases' | 'sortOrder'>[]>();
    raw.sort((a, b) => compareBySortOrder(a, b, 1));
    res.json({
      success: true,
      total: raw.length,
      data: raw.map(a => ({
        id: a.id,
        name: a.name,
        category: a.category || 'General',
        icon: a.icon || 'scale',
        aliases: Array.isArray(a.aliases) ? a.aliases : [],
        sortOrder: a.sortOrder ?? 0
      }))
    });
  })
);

// ─── 1. GET /api/admin/practice-areas — MongoDB aggregation filtering, sorting & global facets ───
router.get(
  '/practice-areas',
  asyncHandler(async (req: Request, res: Response) => {
    const page = Math.max(1, parseInt(req.query['page'] as string) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query['limit'] as string) || 50));
    const search = ((req.query['search'] as string) || '').trim();
    const category = ((req.query['category'] as string) || '').trim();
    const status = ((req.query['status'] as string) || 'all').trim();
    const health = ((req.query['health'] as string) || 'all').trim();
    const advocates = ((req.query['advocates'] as string) || 'all').trim();
    const pinnedOnly = req.query['pinned'] === 'true' || req.query['pinned'] === '1';
    const sortBy = ((req.query['sortBy'] as string) || 'sortOrder').trim();
    const sortDir: 1 | -1 = req.query['sortDir'] === 'desc' ? -1 : 1;

    const [specMap, alertCounts] = await Promise.all([
      buildSpecCountMap().catch((err: unknown): SpecCountMap => {
        console.warn('[adminPracticeAreasRoutes] buildSpecCountMap failed:', err);
        return {};
      }),
      Notification.aggregate<{ _id: string | null; count: number }>([
        { $match: { 'metadata.practiceAreaId': { $exists: true, $ne: null } } },
        { $group: { _id: '$metadata.practiceAreaId', count: { $sum: 1 } } }
      ]).catch((err: unknown): { _id: string | null; count: number }[] => {
        console.warn('[adminPracticeAreasRoutes] Notification aggregate failed:', err);
        return [];
      })
    ]);

    const alertMap: Record<string, number> = {};
    for (const item of alertCounts) {
      if (item._id) alertMap[item._id] = item.count;
    }

    const baseQuery = {
      page,
      limit,
      search,
      category,
      status,
      health,
      advocates,
      pinnedOnly,
      sortBy,
      sortDir
    };

    const aggResults = await PracticeAreaModel.aggregate<AdminPracticeAreaAggregateResult<AggregatedAdminArea>>(
      buildAdminPracticeAreasPipeline(baseQuery, specMap, alertMap)
    );
    const aggResult = aggResults[0] || { categories: [], summary: [], totalFiltered: [], pageDocs: [] };

    const total = aggResult.totalFiltered[0]?.count || 0;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const safePage = Math.min(page, totalPages);

    let pageDocs = aggResult.pageDocs;
    if (safePage !== page && total > 0 && pageDocs.length === 0) {
      const clampedAgg = await PracticeAreaModel.aggregate<AdminPracticeAreaAggregateResult<AggregatedAdminArea>>(
        buildAdminPracticeAreasPipeline({ ...baseQuery, page: safePage }, specMap, alertMap)
      );
      pageDocs = clampedAgg[0]?.pageDocs || [];
    }

    const categoryCounts: Record<string, number> = {};
    for (const catRow of aggResult.categories) {
      if (catRow._id) categoryCounts[catRow._id] = catRow.count;
    }

    const summary: Partial<AdminPracticeAreaFacetSummary> = aggResult.summary[0] || {};
    const totalCatalog = summary.totalCatalog || 0;
    const facets = {
      totalCatalog,
      categories: categoryCounts,
      status: {
        all: totalCatalog,
        published: summary.published || 0,
        draft: summary.draft || 0,
        popular: summary.popular || 0,
        featured: summary.featured || 0,
        sensitive: summary.sensitive || 0,
        lowHealth: summary.lowHealth || 0
      },
      health: {
        all: totalCatalog,
        needsWork: summary.needsWork || 0,
        good: summary.good || 0,
        excellent: summary.excellent || 0,
        missingHi: summary.missingHi || 0,
        missingSimple: summary.missingSimple || 0,
        missingFaqs: summary.missingFaqs || 0,
        missingActs: summary.missingActs || 0
      },
      advocates: {
        all: totalCatalog,
        zero: summary.advZero || 0,
        has: summary.advHas || 0,
        high: summary.advHigh || 0
      },
      pinned: summary.pinned || 0
    };

    const pageSlice: EnrichedAdminArea[] = pageDocs.map(a => {
      const stats = resolveAreaStats(a.name || '', a.aliases || [], specMap);
      return {
        ...a,
        category: a.category || 'General',
        aliases: Array.isArray(a.aliases) ? a.aliases : [],
        subfields: Array.isArray(a.subfields) ? a.subfields : [],
        relevantActs: Array.isArray(a.relevantActs) ? a.relevantActs : [],
        typicalForums: Array.isArray(a.typicalForums) ? a.typicalForums : [],
        faqs: Array.isArray(a.faqs) ? a.faqs : [],
        forumJourney: Array.isArray(a.forumJourney) ? a.forumJourney : [],
        documentsChecklist: Array.isArray(a.documentsChecklist) ? a.documentsChecklist : [],
        isPublished: a.isPublished !== false,
        isSensitive: Boolean(a.isSensitive),
        healthScore: typeof a.healthScore === 'number' ? a.healthScore : computeAreaCompletenessScore(a),
        advocateCount: stats.totalCount,
        verifiedCount: stats.verifiedCount,
        avgExperience: stats.avgExperience,
        avgRating: stats.avgRating,
        feeRange: {
          min: stats.feeMin,
          median: stats.feeMedian,
          max: stats.feeMax
        },
        topCities: stats.topCities || [],
        availableCount: stats.availableCount,
        alertSubscriptionsCount: a.alertSubscriptionsCount ?? (alertMap[a.id] || 0)
      };
    });

    // Compute landmark judgment counts only for the returned page slice via scoped service helper
    let landmarkMap: Record<string, number> = {};
    try {
      landmarkMap = await countLandmarksForAreas(pageSlice);
    } catch (err) {
      console.warn('[adminPracticeAreasRoutes] Landmark count lookup failed:', err);
    }

    const data = pageSlice.map(a => ({
      ...a,
      landmarkCount: landmarkMap[a.id] || 0
    }));

    const allCats = Object.keys(categoryCounts).sort();

    res.json({
      success: true,
      total,
      page: safePage,
      limit,
      totalPages,
      categories: ['All', ...allCats],
      facets,
      data
    });
  })
);

// ─── 2. GET /api/admin/practice-areas/analytics — Summary & global catalog completeness ───

router.get(
  '/practice-areas/analytics',
  asyncHandler(async (_req: Request, res: Response) => {
    const [areas, lawyers, specMap] = await Promise.all([
      PracticeAreaModel.find(
        {},
        'id name name_hi category description description_hi simpleDescription simpleTagline subfields relevantActs typicalForums aliases faqs forumJourney documentsChecklist popular isPublished isFeatured'
      ).lean<LeanPracticeArea[]>(),
      Lawyer.find({ isVerified: true }, 'specializations').lean<{ specializations?: string[] }[]>(),
      buildSpecCountMap().catch((err: unknown): SpecCountMap => {
        console.warn('[adminPracticeAreasRoutes] Spec count map failed in analytics:', err);
        return {};
      })
    ]);

    const total = areas.length;
    let published = 0;
    let popular = 0;
    let featured = 0;
    let totalAdvocates = 0;
    let scoreSum = 0;
    let lowHealthCount = 0;
    let lowHealthUnder80Count = 0;
    let missingHindiCount = 0;
    let missingActsCount = 0;
    let missingFaqsCount = 0;
    let missingSimpleCount = 0;

    const catCounts: Record<string, number> = {};
    const zeroAdvocatePublishedAreas: Array<{ id: string; name: string; category: string }> = [];
    const allAliases = new Set<string>();
    const countedSpecKeys = new Set<string>();

    for (const a of areas) {
      const isPub = a.isPublished !== false;
      if (isPub) published++;
      if (a.popular) popular++;
      if (a.isFeatured) featured++;

      const cat = a.category || 'General';
      catCounts[cat] = (catCounts[cat] || 0) + 1;

      const areaKeys = new Set<string>();
      const cleanName = String(a.name || '').toLowerCase().trim();
      if (cleanName) {
        allAliases.add(cleanName);
        areaKeys.add(cleanName);
      }
      if (Array.isArray(a.aliases)) {
        a.aliases.forEach((al: string) => {
          const clean = String(al || '').toLowerCase().trim();
          if (clean) {
            allAliases.add(clean);
            areaKeys.add(clean);
          }
        });
      }

      for (const key of areaKeys) {
        if (!countedSpecKeys.has(key) && specMap[key]) {
          totalAdvocates += specMap[key].totalCount || 0;
          countedSpecKeys.add(key);
        }
      }

      const stats = resolveAreaStats(a.name || '', a.aliases || [], specMap);
      if (isPub && (stats.totalCount || 0) === 0) {
        zeroAdvocatePublishedAreas.push({ id: a.id, name: a.name, category: cat });
      }

      const score = computeAreaCompletenessScore(a);
      scoreSum += score;
      if (score < 70) lowHealthCount++;
      if (score < 80) lowHealthUnder80Count++;
      if (!a.name_hi || !a.description_hi) missingHindiCount++;
      if (!Array.isArray(a.relevantActs) || a.relevantActs.length < 2) missingActsCount++;
      if (!Array.isArray(a.faqs) || a.faqs.length < 2) missingFaqsCount++;
      if (!a.simpleDescription || a.simpleDescription.length < 10) missingSimpleCount++;
    }

    const lawyerSpecs = new Set<string>();
    lawyers.forEach(l => {
      if (Array.isArray(l.specializations)) {
        l.specializations.forEach((s: string) => {
          const clean = String(s || '').trim().toLowerCase();
          if (clean) lawyerSpecs.add(clean);
        });
      }
    });

    const unmatchedSpecs: string[] = [];
    for (const spec of lawyerSpecs) {
      if (!allAliases.has(spec)) {
        unmatchedSpecs.push(spec);
      }
    }

    res.json({
      success: true,
      data: {
        summary: {
          total,
          published,
          drafts: total - published,
          popular,
          featured,
          totalAdvocates
        },
        completeness: {
          avgHealthScore: total > 0 ? Math.round(scoreSum / total) : 0,
          lowHealthCount,
          lowHealthUnder80Count,
          missingHindiCount,
          missingActsCount,
          missingFaqsCount,
          missingSimpleCount
        },
        zeroAdvocatePublishedAreas,
        categoryCounts: catCounts,
        lawyerSpecializationCount: lawyerSpecs.size,
        unmatchedSpecializations: unmatchedSpecs
      }
    });
  })
);

// ─── 3. GET /api/admin/practice-areas/demand-gaps — Zero-result search tracking ───
router.get(
  '/practice-areas/demand-gaps',
  asyncHandler(async (_req: Request, res: Response) => {
    const gaps = await PracticeSearchLog.find().sort({ count: -1, lastSeen: -1 }).limit(30).lean();
    res.json({
      success: true,
      total: gaps.length,
      data: gaps
    });
  })
);

// ─── 3b. DELETE /api/admin/practice-areas/demand-gaps/:id — Dismiss a demand gap ───
router.delete(
  '/practice-areas/demand-gaps/:id',
  asyncHandler(async (req: Request, res: Response) => {
    const rawId = req.params['id'];
    const id = (Array.isArray(rawId) ? rawId[0] : (rawId as string)) || '';
    const isObjectId = /^[0-9a-fA-F]{24}$/.test(id);
    const query = isObjectId ? { _id: id } : { query: id.toLowerCase().trim() };

    const deleted = await PracticeSearchLog.findOneAndDelete(query);
    if (!deleted) {
      res.status(404).json({ success: false, message: 'Demand gap entry not found.' });
      return;
    }

    res.json({
      success: true,
      message: `Dismissed demand gap "${deleted.query}".`
    });
  })
);

// ─── 4. GET /api/admin/practice-areas/export — JSON export of all practice areas ───
router.get(
  '/practice-areas/export',
  asyncHandler(async (_req: Request, res: Response) => {
    const areas = await PracticeAreaModel.find().sort({ sortOrder: 1, name: 1 }).lean();
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', 'attachment; filename="practice-areas-catalog.json"');
    res.json(areas);
  })
);

// ─── 5. POST /api/admin/practice-areas/import — Bulk JSON import with full-DB skip & audit ───
router.post(
  '/practice-areas/import',
  asyncHandler(async (req: Request, res: Response) => {
    const rawBody = req.body;
    const items = Array.isArray(rawBody) ? rawBody : rawBody?.items;
    const strategy: 'upsert' | 'skip_existing' = rawBody?.strategy === 'skip_existing' ? 'skip_existing' : 'upsert';

    if (!Array.isArray(items) || items.length === 0) {
      res.status(400).json({ success: false, message: 'Expected a non-empty array of practice areas' });
      return;
    }

    const existingDocs = await PracticeAreaModel.find({}, 'id version name category')
      .lean<Pick<LeanPracticeArea, 'id' | 'version' | 'name' | 'category'>[]>();
    const existingMap = new Map<string, Pick<LeanPracticeArea, 'id' | 'version' | 'name' | 'category'>>(
      existingDocs.map(d => [d.id, d])
    );

    const adminUser = resolveAuditActor(req);
    const editedAt = new Date();
    const auditLogs: AuditLogPayload[] = [];
    const ops: BulkOp[] = [];
    let upserted = 0;
    let skipped = 0;
    let skippedInvalid = 0;

    for (const item of items) {
      if (!item || typeof item !== 'object' || !item.name || !item.category) {
        skippedInvalid++;
        continue;
      }

      const id = String(item.id || '').trim() || slugifyPracticeAreaId(item.name);

      if (!id) {
        skippedInvalid++;
        continue;
      }

      const existing = existingMap.get(id);
      if (strategy === 'skip_existing' && existing) {
        skipped++;
        continue;
      }

      const nextVersion = existing ? (existing.version || 1) + 1 : 1;
      const safeItem = pickPracticeAreaFields(item);

      ops.push({
        updateOne: {
          filter: { id },
          update: {
            $set: {
              ...safeItem,
              id,
              version: nextVersion,
              ...(!existing && !safeItem['provenance'] ? {
                provenance: {
                  sourceAuthority: 'LegalConnect Admin Import',
                  sourceUrl: '',
                  jurisdiction: 'Union of India',
                  documentType: 'Practice Area Taxonomy',
                  retrievedAt: editedAt,
                  lastVerifiedAt: editedAt,
                  contentVersion: 1,
                  sourceHash: '',
                  extractionMethod: 'manual_review' as const,
                  reviewStatus: 'verified',
                  reviewedBy: adminUser,
                  license: 'Government Open Data License (GODL-India)'
                }
              } : {})
            }
          },
          upsert: true
        }
      });

      const cleanName = String(item.name).trim();
      auditLogs.push({
        entityType: 'PracticeArea',
        entityId: id,
        editedBy: adminUser,
        editedAt,
        fieldChanged: existing ? 'bulk_import' : 'created',
        previousValue: existing ? `v${existing.version || 1} — ${existing.name}` : null,
        newValue: existing ? `v${nextVersion} — ${cleanName}` : cleanName,
        version: nextVersion,
        changeNote: existing ? 'Bulk JSON catalog import (updated)' : 'Bulk JSON catalog import (created)'
      });

      existingMap.set(id, { id, version: nextVersion, name: cleanName, category: item.category });
      upserted++;
    }

    if (ops.length > 0) {
      await PracticeAreaModel.bulkWrite(ops, { ordered: false });
    }

    if (auditLogs.length > 0) {
      await ContentEditLogModel.insertMany(auditLogs).catch(err => {
        console.warn('[adminPracticeAreasRoutes] Import audit log insert failed:', err);
      });
    }

    if (upserted > 0) invalidatePracticeAreaCache();

    res.json({
      success: true,
      upserted,
      skipped,
      skippedInvalid,
      message: `Imported ${upserted} practice area(s)${skipped > 0 ? `, skipped ${skipped} existing` : ''}${skippedInvalid > 0 ? `, ignored ${skippedInvalid} invalid` : ''}.`
    });
  })
);

// ─── 6. PATCH /api/admin/practice-areas/reorder — Conflict-free sort order update ───
router.patch(
  '/practice-areas/reorder',
  asyncHandler(async (req: Request, res: Response) => {
    const mode = req.body?.mode;
    const actor = resolveAuditActor(req);
    const editedAt = new Date();

    if (mode === 'auto-sequence') {
      const all = await PracticeAreaModel.find({}, 'id name popular sortOrder version')
        .lean<Pick<LeanPracticeArea, 'id' | 'name' | 'popular' | 'sortOrder' | 'version'>[]>();
      all.sort((a, b) => compareBySortOrder(a, b, 1));
      if (all.length === 0) {
        res.json({ success: true, message: 'No practice areas to sequence.' });
        return;
      }

      const ops: BulkOp[] = [];
      const auditLogs: AuditLogPayload[] = [];
      all.forEach((a, idx: number) => {
        const nextRank = idx + 1;
        const prevRank = a.sortOrder || 0;
        if (prevRank !== nextRank) {
          const nextVersion = (a.version || 1) + 1;
          ops.push({
            updateOne: { filter: { id: a.id }, update: { $set: { sortOrder: nextRank, version: nextVersion } } }
          });
          auditLogs.push({
            entityType: 'PracticeArea',
            entityId: a.id,
            editedBy: actor,
            editedAt,
            fieldChanged: 'sortOrder',
            previousValue: prevRank,
            newValue: nextRank,
            version: nextVersion,
            changeNote: 'Auto-sequenced catalog priority rank'
          });
        }
      });

      if (ops.length > 0) {
        await PracticeAreaModel.bulkWrite(ops);
        await ContentEditLogModel.insertMany(auditLogs).catch(err => {
          console.warn('[adminPracticeAreasRoutes] Auto-sequence audit log failed:', err);
        });
        invalidatePracticeAreaCache();
      }
      res.json({ success: true, message: `Sequenced ${all.length} practice areas (#1 to #${all.length}).` });
      return;
    }

    const items: { id: string; sortOrder: number }[] = req.body?.items || [];
    const offset = Math.max(0, Math.floor(Number(req.body?.offset) || 0));

    if (!Array.isArray(items) || items.length === 0) {
      res.status(400).json({ success: false, message: 'items array is required' });
      return;
    }

    const validItems = items.filter(
      item =>
        item &&
        typeof item.id === 'string' &&
        item.id.trim().length > 0 &&
        typeof item.sortOrder === 'number' &&
        Number.isInteger(item.sortOrder) &&
        item.sortOrder >= 0
    );

    if (validItems.length !== items.length) {
      res.status(400).json({ success: false, message: 'Each reorder item requires a valid id and non-negative numeric sortOrder.' });
      return;
    }

    const all = await PracticeAreaModel.find({}, 'id name popular sortOrder version')
      .lean<Pick<LeanPracticeArea, 'id' | 'name' | 'popular' | 'sortOrder' | 'version'>[]>();
    all.sort((a, b) => compareBySortOrder(a, b, 1));
    const existingById = new Map(all.map(a => [a.id, a]));

    const nextRankById = new Map<string, number>();
    if (offset > 0) {
      // Ensure preceding and trailing items maintain non-colliding sequential ranks
      const payloadIds = new Set(validItems.map(i => i.id.trim()));
      const others = all.filter(a => !payloadIds.has(a.id));

      for (let i = 0; i < Math.min(offset, others.length); i++) {
        const expectedRank = i + 1;
        if ((others[i].sortOrder || 0) !== expectedRank) {
          nextRankById.set(others[i].id, expectedRank);
        }
      }

      const tailStartRank = offset + validItems.length + 1;
      for (let i = offset; i < others.length; i++) {
        const currentOrder = others[i].sortOrder || 0;
        if (currentOrder > 0 && currentOrder < tailStartRank) {
          nextRankById.set(others[i].id, tailStartRank + (i - offset));
        }
      }
    }

    for (const item of validItems) {
      nextRankById.set(item.id.trim(), Math.floor(item.sortOrder));
    }

    const ops: BulkOp[] = [];
    const auditLogs: AuditLogPayload[] = [];
    for (const [targetId, nextRank] of nextRankById.entries()) {
      const current = existingById.get(targetId);
      const prevRank = current ? (current.sortOrder || 0) : null;
      if (current && prevRank === nextRank) continue;

      const nextVersion = current ? (current.version || 1) + 1 : 1;
      ops.push({
        updateOne: {
          filter: { id: targetId },
          update: { $set: { sortOrder: nextRank, ...(current ? { version: nextVersion } : {}) } }
        }
      });
      if (current) {
        auditLogs.push({
          entityType: 'PracticeArea',
          entityId: targetId,
          editedBy: actor,
          editedAt,
          fieldChanged: 'sortOrder',
          previousValue: prevRank,
          newValue: nextRank,
          version: nextVersion,
          changeNote: 'Priority rank reordered'
        });
      }
    }

    if (ops.length > 0) {
      await PracticeAreaModel.bulkWrite(ops);
      if (auditLogs.length > 0) {
        await ContentEditLogModel.insertMany(auditLogs).catch(err => {
          console.warn('[adminPracticeAreasRoutes] Reorder audit log failed:', err);
        });
      }
      invalidatePracticeAreaCache();
    }

    res.json({
      success: true,
      message: `Reordered ${validItems.length} practice areas.`
    });
  })
);

// ─── 6a. PATCH /api/admin/practice-areas/bulk-status — Batch status toggles ───
router.patch(
  '/practice-areas/bulk-status',
  asyncHandler(async (req: Request, res: Response) => {
    const rawIds = req.body?.ids;
    const rawPatch = req.body?.patch;
    const changeNote = typeof req.body?.changeNote === 'string' && req.body.changeNote.trim()
      ? req.body.changeNote.trim()
      : 'Bulk status update';

    if (!Array.isArray(rawIds) || rawIds.length === 0) {
      res.status(400).json({ success: false, message: 'Non-empty ids array is required.' });
      return;
    }

    const ids = Array.from(new Set(rawIds.map((id: unknown) => String(id || '').trim()).filter(Boolean)));
    if (ids.length === 0) {
      res.status(400).json({ success: false, message: 'Valid ids are required.' });
      return;
    }

    const allowedFields = ['isPublished', 'isFeatured', 'popular'] as const;
    const cleanPatch: Record<string, boolean> = {};
    for (const field of allowedFields) {
      if (typeof rawPatch?.[field] === 'boolean') {
        cleanPatch[field] = rawPatch[field];
      }
    }

    if (Object.keys(cleanPatch).length === 0) {
      res.status(400).json({ success: false, message: 'At least one valid boolean status field is required in patch.' });
      return;
    }

    const docs = await PracticeAreaModel.find(
      { id: { $in: ids } },
      'id version isPublished isFeatured popular'
    ).lean<Array<{ _id: Types.ObjectId } & Pick<LeanPracticeArea, 'id' | 'version' | 'isPublished' | 'isFeatured' | 'popular'>>>();

    const actor = resolveAuditActor(req);
    const editedAt = new Date();
    const ops: BulkOp[] = [];
    const auditLogs: AuditLogPayload[] = [];

    for (const doc of docs) {
      const nextVersion = (doc.version || 1) + 1;
      const changedFields: Partial<Record<'isPublished' | 'isFeatured' | 'popular', boolean>> = {};
      const statusLookup: Record<'isPublished' | 'isFeatured' | 'popular', boolean> = {
        isPublished: doc.isPublished,
        isFeatured: doc.isFeatured,
        popular: doc.popular
      };

      for (const field of allowedFields) {
        const nextVal = cleanPatch[field];
        if (nextVal === undefined) continue;
        const prevVal = statusLookup[field];
        if (prevVal !== nextVal) {
          changedFields[field] = nextVal;
          auditLogs.push({
            entityType: 'PracticeArea',
            entityId: doc.id,
            editedBy: actor,
            editedAt,
            fieldChanged: field,
            previousValue: prevVal ?? null,
            newValue: nextVal,
            version: nextVersion,
            changeNote
          });
        }
      }

      if (Object.keys(changedFields).length > 0) {
        ops.push({
          updateOne: {
            filter: { _id: doc._id },
            update: { $set: { ...changedFields, version: nextVersion } }
          }
        });
      }
    }

    if (ops.length > 0) {
      await PracticeAreaModel.bulkWrite(ops, { ordered: false });
      await ContentEditLogModel.insertMany(auditLogs).catch(err => {
        console.warn('[adminPracticeAreasRoutes] Bulk status audit log failed:', err);
      });
      invalidatePracticeAreaCache();
    }

    res.json({
      success: true,
      modifiedCount: ops.length,
      message: `Updated ${ops.length} practice area(s).`
    });
  })
);

// ─── 6b-batch. POST /api/admin/practice-areas/bulk-delete — Batch deletion ───
router.post(
  '/practice-areas/bulk-delete',
  asyncHandler(async (req: Request, res: Response) => {
    const rawIds = req.body?.ids;
    if (!Array.isArray(rawIds) || rawIds.length === 0) {
      res.status(400).json({ success: false, message: 'Non-empty ids array is required.' });
      return;
    }

    const cleanIds = Array.from(new Set(rawIds.map((id: unknown) => String(id || '').trim()).filter(Boolean)));
    const objectIds = cleanIds.filter(id => /^[0-9a-fA-F]{24}$/.test(id));
    const filter = objectIds.length > 0
      ? { $or: [{ id: { $in: cleanIds } }, { _id: { $in: objectIds } }] }
      : { id: { $in: cleanIds } };

    const docs = await PracticeAreaModel.find(filter, '_id id name version')
      .lean<Array<{ _id: Types.ObjectId } & Pick<LeanPracticeArea, 'id' | 'name' | 'version'>>>();
    if (docs.length === 0) {
      res.status(404).json({ success: false, message: 'No matching practice areas found to delete.' });
      return;
    }

    const result = await PracticeAreaModel.deleteMany({ _id: { $in: docs.map(d => d._id) } });
    const actor = resolveAuditActor(req);
    const editedAt = new Date();
    const auditLogs: AuditLogPayload[] = docs.map(d => ({
      entityType: 'PracticeArea',
      entityId: d.id,
      editedBy: actor,
      editedAt,
      fieldChanged: 'deleted',
      previousValue: d.name,
      newValue: null,
      version: (d.version || 1) + 1,
      changeNote: 'Bulk catalog delete'
    }));

    await ContentEditLogModel.insertMany(auditLogs).catch(err => {
      console.warn('[adminPracticeAreasRoutes] Bulk delete audit log failed:', err);
    });

    invalidatePracticeAreaCache();

    res.json({
      success: true,
      deletedCount: result.deletedCount || docs.length,
      message: `Deleted ${result.deletedCount || docs.length} practice area(s).`
    });
  })
);

// ─── 6b. PATCH /api/admin/practice-areas/:id/pin-top — Atomic #1 pin across all pages ───
router.patch(
  '/practice-areas/:id/pin-top',
  asyncHandler(async (req: Request, res: Response) => {
    const rawId = req.params['id'];
    const id = (Array.isArray(rawId) ? rawId[0] : (rawId as string)) || '';

    const area = await PracticeAreaModel.findOne(buildAreaQuery(id));
    if (!area) {
      res.status(404).json({ success: false, message: 'Practice area not found.' });
      return;
    }

    const prevSortOrder = area.sortOrder || 0;
    await PracticeAreaModel.updateMany(
      { id: { $ne: area.id }, sortOrder: { $gt: 0 } },
      { $inc: { sortOrder: 1 } }
    );

    area.sortOrder = 1;
    await recordSingleFieldAudit(req, area, 'sortOrder', prevSortOrder, 1, 'Pinned to #1 priority');
    await area.save();
    invalidatePracticeAreaCache();

    res.json({
      success: true,
      message: `Pinned "${area.name}" to Top (#1 Priority).`,
      data: { sortOrder: area.sortOrder, version: area.version }
    });
  })
);

// ─── 7. PATCH /api/admin/practice-areas/backfill-aliases — One-time alias backfill ───
router.patch(
  '/practice-areas/backfill-aliases',
  asyncHandler(async (req: Request, res: Response) => {
    const candidates = await PracticeAreaModel.find(
      {
        id: { $in: Object.keys(DEFAULT_PRACTICE_AREA_ALIASES) },
        $or: [{ aliases: { $exists: false } }, { aliases: { $size: 0 } }]
      },
      'id version'
    ).lean<Array<Pick<LeanPracticeArea, 'id' | 'version'>>>();

    const actor = resolveAuditActor(req);
    const editedAt = new Date();
    const ops: BulkOp[] = [];
    const auditLogs: AuditLogPayload[] = [];

    for (const doc of candidates) {
      const aliases = DEFAULT_PRACTICE_AREA_ALIASES[doc.id];
      if (!aliases || aliases.length === 0) continue;
      const nextVersion = (doc.version || 1) + 1;
      ops.push({
        updateOne: {
          filter: { id: doc.id },
          update: { $set: { aliases, version: nextVersion } }
        }
      });
      auditLogs.push({
        entityType: 'PracticeArea',
        entityId: doc.id,
        editedBy: actor,
        editedAt,
        fieldChanged: 'aliases',
        previousValue: [],
        newValue: aliases,
        version: nextVersion,
        changeNote: 'Backfilled default aliases'
      });
    }

    const updated = ops.length;
    if (ops.length > 0) {
      await PracticeAreaModel.bulkWrite(ops, { ordered: false });
      await ContentEditLogModel.insertMany(auditLogs).catch(err => {
        console.warn('[adminPracticeAreasRoutes] Backfill aliases audit log failed:', err);
      });
      invalidatePracticeAreaCache();
    }

    res.json({
      success: true,
      message: `Backfilled aliases for ${updated} practice areas.`,
      updatedCount: updated
    });
  })
);

// ─── 8. POST /api/admin/practice-areas — Create new practice area ───
router.post(
  '/practice-areas',
  asyncHandler(async (req: Request, res: Response) => {
    const body = req.body;

    if (!body.name || !body.category || !body.description) {
      res.status(400).json({
        success: false,
        message: 'name, category, and description are required.'
      });
      return;
    }

    const id = String(body.id || '').trim() || slugifyPracticeAreaId(body.name);

    if (!id) {
      res.status(400).json({
        success: false,
        message: 'A valid practice area slug/name with alphanumeric characters is required.'
      });
      return;
    }

    const existing = await PracticeAreaModel.findOne({ id });
    if (existing) {
      res.status(409).json({
        success: false,
        message: `Practice area "${id}" already exists.`
      });
      return;
    }

    const actor = resolveAuditActor(req);
    const safeBody = pickPracticeAreaFields(body);
    const created = await PracticeAreaModel.create({
      ...safeBody,
      id,
      icon: safeBody['icon'] || 'scale',
      accent: safeBody['accent'] || 'blue',
      aliases: safeBody['aliases'] || [],
      subfields: safeBody['subfields'] || [],
      relevantActs: safeBody['relevantActs'] || [],
      typicalForums: safeBody['typicalForums'] || [],
      faqs: safeBody['faqs'] || [],
      forumJourney: safeBody['forumJourney'] || [],
      documentsChecklist: safeBody['documentsChecklist'] || [],
      popular: Boolean(safeBody['popular']),
      isFeatured: Boolean(safeBody['isFeatured']),
      isPublished: safeBody['isPublished'] !== false,
      sortOrder: Number(safeBody['sortOrder']) || 0,
      version: 1,
      provenance: safeBody['provenance'] || {
        sourceAuthority: 'LegalConnect Admin',
        sourceUrl: '',
        jurisdiction: 'Union of India',
        documentType: 'Practice Area Taxonomy',
        retrievedAt: new Date(),
        lastVerifiedAt: new Date(),
        contentVersion: 1,
        sourceHash: '',
        extractionMethod: 'manual_review',
        reviewStatus: 'verified',
        reviewedBy: actor,
        license: 'Government Open Data License (GODL-India)'
      }
    });

    await ContentEditLogModel.create({
      entityType: 'PracticeArea',
      entityId: created.id,
      editedBy: actor,
      editedAt: new Date(),
      fieldChanged: 'created',
      previousValue: null,
      newValue: created.name,
      version: 1,
      changeNote: 'Created practice area'
    }).catch(err => {
      console.warn('[adminPracticeAreasRoutes] Create audit log failed:', err);
    });

    // Auto-resolve any matching 0-result search logs now covered by this new practice area
    const rawAliases = Array.isArray(safeBody['aliases']) ? safeBody['aliases'] : [];
    const resolvedTerms = [safeBody['name'], ...rawAliases]
      .map((t: unknown) => String(t || '').trim().toLowerCase())
      .filter((t: string) => t.length > 0);
    if (resolvedTerms.length > 0) {
      await PracticeSearchLog.deleteMany({ query: { $in: resolvedTerms } }).catch(err => {
        console.warn('[adminPracticeAreasRoutes] Demand gap cleanup on create failed:', err);
      });
    }

    invalidatePracticeAreaCache();

    res.status(201).json({
      success: true,
      message: 'Practice area created successfully.',
      data: created
    });
  })
);

// ─── 9. GET /api/admin/practice-areas/:id — Single practice area with preview & stats ───
router.get(
  '/practice-areas/:id',
  asyncHandler(async (req: Request, res: Response) => {
    const rawId = req.params['id'];
    const id = (Array.isArray(rawId) ? rawId[0] : (rawId as string)) || '';

    const area = await PracticeAreaModel.findOne(buildAreaQuery(id)).lean<LeanPracticeArea | null>();

    if (!area) {
      res.status(404).json({ success: false, message: 'Practice area not found.' });
      return;
    }

    // Enrich with live advocate stats
    let stats: AdvocateStats | null = null;
    try {
      const specMap = await buildSpecCountMap();
      stats = resolveAreaStats(area.name, area.aliases || [], specMap);
    } catch (err) {
      console.warn('[adminPracticeAreasRoutes] Advocate stats resolution failed:', err);
    }

    // Fetch top 6 matched verified lawyers for preview
    let featuredLawyers: FeaturedLawyerSummary[] = [];
    try {
      const aliasRegex = buildAliasRegex(area.name, area.aliases || []);
      featuredLawyers = await Lawyer.find({
        isVerified: true,
        specializations: { $regex: aliasRegex }
      })
        .select('name city rating experience consultationFee avatarUrl isVerified specializations languagesSpoken isAvailable')
        .sort({ rating: -1, experience: -1 })
        .limit(6)
        .lean<FeaturedLawyerSummary[]>();
    } catch (err) {
      console.warn('[adminPracticeAreasRoutes] Featured lawyers lookup failed:', err);
    }

    // Resolve bare acts via aggregated service without loading full chapters
    let resolvedActs: ResolvedBareActSummary[] = [];
    try {
      resolvedActs = await resolveBareActs(area.relevantActs || []);
    } catch (err) {
      console.warn('[adminPracticeAreasRoutes] Bare act resolution failed:', err);
    }

    // Alert count
    let alertCount = 0;
    try {
      alertCount = await Notification.countDocuments({ 'metadata.practiceAreaId': area.id });
    } catch (err) {
      console.warn('[adminPracticeAreasRoutes] Alert subscription count failed:', err);
    }

    // Landmark judgments resolution
    interface LandmarkDecisionItem {
      caseId?: string;
      title?: string;
      citation?: string;
      court?: string;
      decisionDate?: Date | string;
      holding?: string;
      ratioDecidendi?: string;
      treatment?: string;
      summary?: string;
    }
    let landmarkDecisions: LandmarkDecisionItem[] = [];
    try {
      const orClauses: QueryFilter<IJudicialDecision>[] = (area.relevantActs || [])
        .map((act: string) => act.replace(/\(.*\)/, '').trim())
        .filter((cleanAct: string) => cleanAct.length >= 2)
        .map((cleanAct: string) => ({
          connectedActs: { $regex: new RegExp(escapeRegex(cleanAct), 'i') }
        }));
      if (area.name) {
        const kw = area.name.replace(/&.*/, '').trim();
        if (kw.length > 3) orClauses.push({ issues: { $regex: new RegExp(escapeRegex(kw), 'i') } });
      }
      if (orClauses.length > 0) {
        landmarkDecisions = await JudicialDecision.find({ $or: orClauses, isLandmark: true })
          .select('caseId title citation court decisionDate holding ratioDecidendi treatment summary')
          .limit(4)
          .lean<LandmarkDecisionItem[]>();
      }
    } catch (err) {
      console.warn('[adminPracticeAreasRoutes] Landmark judgment lookup failed:', err);
    }

    res.json({
      success: true,
      data: {
        ...area,
        advocateCount: stats?.totalCount || 0,
        verifiedCount: stats?.verifiedCount || 0,
        avgExperience: stats?.avgExperience || 0,
        avgRating: stats?.avgRating || 0,
        feeRange: stats ? { min: stats.feeMin, median: stats.feeMedian, max: stats.feeMax } : undefined,
        topCities: stats?.topCities || [],
        availableCount: stats?.availableCount || 0,
        alertSubscriptionsCount: alertCount,
        featuredLawyers,
        resolvedActs,
        landmarkDecisions
      }
    });
  })
);

// ─── 10. PUT /api/admin/practice-areas/:id — Update with audit trail ───
router.put(
  '/practice-areas/:id',
  asyncHandler(async (req: Request, res: Response) => {
    const rawId = req.params['id'];
    const id = (Array.isArray(rawId) ? rawId[0] : (rawId as string)) || '';
    const updatePayload = req.body;

    const existing = await PracticeAreaModel.findOne(buildAreaQuery(id));

    if (!existing) {
      res.status(404).json({ success: false, message: 'Practice area not found.' });
      return;
    }

    // Audit trail
    const adminUser = resolveAuditActor(req);
    const fieldsToTrack = [
      'name', 'name_hi', 'description', 'description_hi', 'tagline', 'accent',
      'simpleDescription', 'simpleDescription_hi', 'simpleTagline',
      'category', 'icon', 'subfields', 'relevantActs', 'typicalForums', 'aliases',
      'faqs', 'forumJourney', 'documentsChecklist', 'popular', 'isFeatured',
      'isPublished', 'sortOrder'
    ];
    const logs: AuditLogPayload[] = [];
    const newVersion = (existing.version || 1) + 1;
    const safeUpdate: Record<string, unknown> = {};
    const existingRecord = existing.toObject() as unknown as Record<string, unknown>;

    const editedAt = new Date();
    for (const field of fieldsToTrack) {
      if (updatePayload[field] === undefined) continue;
      safeUpdate[field] = updatePayload[field];
      const previous = normalizeForAudit(existingRecord[field]);
      const next = normalizeForAudit(updatePayload[field]);
      if (JSON.stringify(previous) === JSON.stringify(next)) continue;

      logs.push({
        entityType: 'PracticeArea',
        entityId: existing.id || id,
        editedBy: adminUser,
        editedAt,
        fieldChanged: field,
        previousValue: previous ?? null,
        newValue: next ?? null,
        version: newVersion,
        changeNote: updatePayload.changeNote || 'Admin editorial update'
      });
    }

    if (logs.length > 0) {
      await ContentEditLogModel.insertMany(logs).catch(err => {
        console.warn('[adminPracticeAreasRoutes] Update audit log insert failed:', err);
      });
    }

    // Only bump the version when content actually changed; write strictly allowlisted fields
    safeUpdate['version'] = logs.length > 0 ? newVersion : (existing.version || 1);
    const updated = await PracticeAreaModel.findOneAndUpdate(
      { _id: existing._id },
      { $set: safeUpdate },
      { new: true, runValidators: true }
    );

    invalidatePracticeAreaCache();

    res.json({
      success: true,
      message: 'Practice area updated successfully.',
      data: updated
    });
  })
);

// ─── 11. DELETE /api/admin/practice-areas/:id ───
router.delete(
  '/practice-areas/:id',
  asyncHandler(async (req: Request, res: Response) => {
    const rawId = req.params['id'];
    const id = (Array.isArray(rawId) ? rawId[0] : (rawId as string)) || '';

    const deleted = await PracticeAreaModel.findOneAndDelete(buildAreaQuery(id));

    if (!deleted) {
      res.status(404).json({ success: false, message: 'Practice area not found.' });
      return;
    }

    await ContentEditLogModel.create({
      entityType: 'PracticeArea',
      entityId: deleted.id,
      editedBy: resolveAuditActor(req),
      editedAt: new Date(),
      fieldChanged: 'deleted',
      previousValue: deleted.name,
      newValue: null,
      version: (deleted.version || 1) + 1,
      changeNote: 'Deleted practice area'
    }).catch(err => {
      console.warn('[adminPracticeAreasRoutes] Delete audit log failed:', err);
    });

    invalidatePracticeAreaCache();

    res.json({
      success: true,
      message: 'Practice area deleted successfully.'
    });
  })
);

// ─── 12. PATCH /api/admin/practice-areas/:id/toggle-popular ───
router.patch(
  '/practice-areas/:id/toggle-popular',
  asyncHandler(async (req: Request, res: Response) => {
    const rawId = req.params['id'];
    const id = (Array.isArray(rawId) ? rawId[0] : (rawId as string)) || '';

    const area = await PracticeAreaModel.findOne(buildAreaQuery(id));

    if (!area) {
      res.status(404).json({ success: false, message: 'Practice area not found.' });
      return;
    }

    const prevPopular = area.popular;
    area.popular = !area.popular;
    await recordSingleFieldAudit(req, area, 'popular', prevPopular, area.popular, 'Quick status toggle');
    await area.save();

    invalidatePracticeAreaCache();

    res.json({
      success: true,
      message: `Practice area "${area.name}" is now ${area.popular ? 'popular' : 'not popular'}.`,
      data: { popular: area.popular, version: area.version }
    });
  })
);

// ─── 13. PATCH /api/admin/practice-areas/:id/toggle-publish ───
router.patch(
  '/practice-areas/:id/toggle-publish',
  asyncHandler(async (req: Request, res: Response) => {
    const rawId = req.params['id'];
    const id = (Array.isArray(rawId) ? rawId[0] : (rawId as string)) || '';

    const area = await PracticeAreaModel.findOne(buildAreaQuery(id));

    if (!area) {
      res.status(404).json({ success: false, message: 'Practice area not found.' });
      return;
    }

    const prevPublished = area.isPublished;
    area.isPublished = !area.isPublished;
    await recordSingleFieldAudit(req, area, 'isPublished', prevPublished, area.isPublished, 'Quick status toggle');
    await area.save();

    invalidatePracticeAreaCache();

    res.json({
      success: true,
      message: `Practice area "${area.name}" is now ${area.isPublished ? 'published' : 'unpublished'}.`,
      data: { isPublished: area.isPublished, version: area.version }
    });
  })
);

// ─── 13b. PATCH /api/admin/practice-areas/:id/toggle-featured ───
router.patch(
  '/practice-areas/:id/toggle-featured',
  asyncHandler(async (req: Request, res: Response) => {
    const rawId = req.params['id'];
    const id = (Array.isArray(rawId) ? rawId[0] : (rawId as string)) || '';

    const area = await PracticeAreaModel.findOne(buildAreaQuery(id));

    if (!area) {
      res.status(404).json({ success: false, message: 'Practice area not found.' });
      return;
    }

    const prevFeatured = area.isFeatured;
    area.isFeatured = !area.isFeatured;
    await recordSingleFieldAudit(req, area, 'isFeatured', prevFeatured, area.isFeatured, 'Quick status toggle');
    await area.save();

    invalidatePracticeAreaCache();

    res.json({
      success: true,
      message: `Practice area "${area.name}" is now ${area.isFeatured ? 'featured' : 'not featured'}.`,
      data: { isFeatured: area.isFeatured, version: area.version }
    });
  })
);

// ─── 14. PATCH /api/admin/practice-areas/:id/aliases — One-click alias add ───
router.patch(
  '/practice-areas/:id/aliases',
  asyncHandler(async (req: Request, res: Response) => {
    const rawId = req.params['id'];
    const id = (Array.isArray(rawId) ? rawId[0] : (rawId as string)) || '';
    const { alias } = req.body;

    if (!alias || typeof alias !== 'string') {
      res.status(400).json({ success: false, message: 'alias string is required.' });
      return;
    }

    const cleanAlias = alias.trim();
    const existing = await PracticeAreaModel.findOne(buildAreaQuery(id));

    if (!existing) {
      res.status(404).json({ success: false, message: 'Practice area not found.' });
      return;
    }

    const currentAliases = Array.isArray(existing.aliases) ? [...existing.aliases] : [];
    const aliasExists = currentAliases.some(a => a.toLowerCase() === cleanAlias.toLowerCase());
    if (!aliasExists) {
      const nextAliases = [...currentAliases, cleanAlias];
      existing.aliases = nextAliases;
      await recordSingleFieldAudit(req, existing, 'aliases', currentAliases, nextAliases, 'Mapped search alias');
      await existing.save();
    }

    // Auto-resolve matching zero-result search demand gap once mapped as an alias
    await PracticeSearchLog.deleteMany({ query: cleanAlias.toLowerCase() }).catch(err => {
      console.warn('[adminPracticeAreasRoutes] Alias demand gap cleanup failed:', err);
    });

    invalidatePracticeAreaCache();

    res.json({
      success: true,
      message: `Added alias "${cleanAlias}" to ${existing.name}.`,
      data: existing
    });
  })
);

// ─── 15. GET /api/admin/practice-areas/:id/history — Audit trail ───
router.get(
  '/practice-areas/:id/history',
  asyncHandler(async (req: Request, res: Response) => {
    const rawId = req.params['id'];
    const id = (Array.isArray(rawId) ? rawId[0] : (rawId as string)) || '';

    const area = await PracticeAreaModel.findOne(buildAreaQuery(id), 'id').lean<{ id: string } | null>();
    const entityIds = Array.from(new Set([area?.id, id].filter(Boolean)));

    const rawLogs = await ContentEditLogModel.find({
      entityType: 'PracticeArea',
      entityId: { $in: entityIds }
    }).sort({ editedAt: -1 }).lean<Array<{ previousValue?: unknown; newValue?: unknown }>>();

    const logs = rawLogs.filter(
      (log) =>
        JSON.stringify(normalizeForAudit(log.previousValue)) !==
        JSON.stringify(normalizeForAudit(log.newValue))
    );

    res.json({
      success: true,
      total: logs.length,
      data: logs
    });
  })
);

export default router;