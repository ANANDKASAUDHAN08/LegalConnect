/**
 * practiceAreaService.ts
 *
 * Centralised service for practice area data enrichment.
 * - Uses a single $unwind aggregation pipeline instead of loading all lawyers into memory (fixes B5).
 * - TTL cache (5 min) for stats, invalidated on admin writes.
 * - Resolves Bare Acts into deep links via the BareAct collection.
 * - Provides real lawyer stats: count, avgExperience, avgRating, feeRange, topCities, availableCount.
 */

import { QueryFilter, Types } from 'mongoose';
import Lawyer from '../models/Lawyer';
import PracticeAreaModel, { IPracticeArea } from '../models/PracticeArea';
import BareAct from '../models/BareAct';
import JudicialDecision, { IJudicialDecision } from '../models/JudicialDecision';
import { escapeRegex } from '../utils/escapeRegex';
import {
  deleteCacheKeys,
  getCache,
  publishCacheInvalidation,
  setCache,
  subscribeCacheInvalidation
} from './statsService';

// ── Types ────────────────────────────────────────────────────────────────

export interface ResolvedBareActSummary {
  name: string;
  shortName: string | null;
  year: number | null;
  sectionCount: number;
  deepLink: string | null;
  isResolved: boolean;
}

interface BareActIndexEntry {
  actName: string;
  shortName: string;
  year: number | null;
  legacy_short_names: string[];
  sectionCount: number;
}

export interface AdvocateStats {
  totalCount: number;
  verifiedCount: number;
  avgExperience: number;
  avgRating: number;
  feeMin: number;
  feeMedian: number;
  feeMax: number;
  topCities: { city: string; count: number }[];
  availableCount: number;
}

export interface SpecCountMap {
  [normalisedSpec: string]: AdvocateStats;
}

export interface HeroSummary {
  totalAreas: number;
  totalAdvocates: number;
  totalCategories: number;
  totalActsLinked: number;
}

export type LeanPracticeArea = Omit<IPracticeArea, keyof import('mongoose').Document> & {
  _id?: Types.ObjectId | string;
};

interface JudicialDecisionCandidate {
  connectedActs?: string[];
  issues?: string[];
}

// ── TTL Cache ────────────────────────────────────────────────────────────

interface CacheEntry<T> {
  data: T;
  expiresAt: number;
}

const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const REDIS_SPEC_COUNT_KEY = 'legal:practice-areas:specCountMap';
const REDIS_HERO_SUMMARY_KEY = 'legal:practice-areas:heroSummary';
const PA_INVALIDATE_CHANNEL = 'legal:invalidate:practice-areas';
const cache = new Map<string, CacheEntry<unknown>>();

subscribeCacheInvalidation(PA_INVALIDATE_CHANNEL, () => {
  cache.clear();
});

function getCached<T>(key: string): T | null {
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    cache.delete(key);
    return null;
  }
  return entry.data as T;
}

function setCached<T>(key: string, data: T): void {
  cache.set(key, { data, expiresAt: Date.now() + CACHE_TTL_MS });
}

/** Clear local cache, shared Redis keys, and notify sibling instances of admin/lawyer updates. */
export function invalidatePracticeAreaCache(): void {
  cache.clear();
  void deleteCacheKeys([REDIS_SPEC_COUNT_KEY, REDIS_HERO_SUMMARY_KEY]);
  void publishCacheInvalidation(PA_INVALIDATE_CHANNEL);
}

// ── Aggregation Pipeline (fixes B5) ──────────────────────────────────────

/**
 * Builds a normalised specialization → AdvocateStats map
 * using a Mongo aggregation pipeline instead of loading all lawyers.
 */
export async function buildSpecCountMap(): Promise<SpecCountMap> {
  const cached = getCached<SpecCountMap>('specCountMap');
  if (cached) return cached;

  const shared = await getCache(REDIS_SPEC_COUNT_KEY) as SpecCountMap | null;
  if (shared) {
    setCached('specCountMap', shared);
    return shared;
  }

  try {
    const pipeline = [
      { $match: { isVerified: true } },
      { $unwind: '$specializations' },
      {
        $group: {
          _id: { $toLower: { $trim: { input: '$specializations' } } },
          totalCount: { $sum: 1 },
          verifiedCount: {
            $sum: { $cond: [{ $eq: ['$isVerified', true] }, 1, 0] }
          },
          avgExperience: { $avg: { $ifNull: ['$experience', 0] } },
          avgRating: { $avg: { $ifNull: ['$rating', 0] } },
          fees: {
            $push: {
              $cond: [{ $gt: ['$consultationFee', 0] }, '$consultationFee', '$$REMOVE']
            }
          },
          cities: { $push: '$city' },
          availableCount: {
            $sum: { $cond: [{ $eq: ['$isAvailable', true] }, 1, 0] }
          }
        }
      }
    ];

    const results = await Lawyer.aggregate(pipeline);

    const map: SpecCountMap = {};
    for (const row of results) {
      const key = row._id as string;
      if (!key) continue;

      // Compute fee stats
      const fees = (row.fees || []).filter((f: number) => f > 0).sort((a: number, b: number) => a - b);
      const feeMin = fees.length > 0 ? fees[0] : 0;
      const feeMax = fees.length > 0 ? fees[fees.length - 1] : 0;
      const feeMedian = fees.length > 0 ? fees[Math.floor(fees.length / 2)] : 0;

      // Top cities
      const cityCounts: Record<string, number> = {};
      for (const city of row.cities || []) {
        if (city) {
          const c = String(city).trim();
          if (c) cityCounts[c] = (cityCounts[c] || 0) + 1;
        }
      }
      const topCities = Object.entries(cityCounts)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([city, count]) => ({ city, count }));

      map[key] = {
        totalCount: row.totalCount || 0,
        verifiedCount: row.verifiedCount || 0,
        avgExperience: Math.round((row.avgExperience || 0) * 10) / 10,
        avgRating: Math.round((row.avgRating || 0) * 10) / 10,
        feeMin,
        feeMedian,
        feeMax,
        topCities,
        availableCount: row.availableCount || 0
      };
    }

    setCached('specCountMap', map);
    void setCache(REDIS_SPEC_COUNT_KEY, map, 300);
    return map;
  } catch (err) {
    console.error('practiceAreaService: aggregation failed, falling back to empty map', err);
    return {};
  }
}

/**
 * Resolve aggregate stats for a single practice area
 * by merging stats from its name + all aliases.
 */
export function resolveAreaStats(
  areaName: string,
  aliases: string[],
  specMap: SpecCountMap
): AdvocateStats {
  const keys = new Set<string>();
  keys.add(areaName.toLowerCase().trim());
  if (Array.isArray(aliases)) {
    aliases.forEach(a => keys.add(a.toLowerCase().trim()));
  }

  let totalCount = 0;
  let verifiedCount = 0;
  let expSum = 0;
  let ratingSum = 0;
  let expCount = 0;
  let ratingCount = 0;
  let availableCount = 0;
  const allFees: number[] = [];
  const cityMerge: Record<string, number> = {};

  for (const key of keys) {
    const stats = specMap[key];
    if (!stats) continue;

    totalCount += stats.totalCount;
    verifiedCount += stats.verifiedCount;
    availableCount += stats.availableCount;

    if (stats.avgExperience > 0) {
      expSum += stats.avgExperience * stats.totalCount;
      expCount += stats.totalCount;
    }
    if (stats.avgRating > 0) {
      ratingSum += stats.avgRating * stats.totalCount;
      ratingCount += stats.totalCount;
    }

    if (stats.feeMin > 0) allFees.push(stats.feeMin);
    if (stats.feeMax > 0) allFees.push(stats.feeMax);
    if (stats.feeMedian > 0) allFees.push(stats.feeMedian);

    for (const c of stats.topCities) {
      cityMerge[c.city] = (cityMerge[c.city] || 0) + c.count;
    }
  }

  allFees.sort((a, b) => a - b);

  return {
    totalCount,
    verifiedCount,
    avgExperience: expCount > 0 ? Math.round((expSum / expCount) * 10) / 10 : 0,
    avgRating: ratingCount > 0 ? Math.round((ratingSum / ratingCount) * 10) / 10 : 0,
    feeMin: allFees.length > 0 ? allFees[0] : 0,
    feeMedian: allFees.length > 0 ? allFees[Math.floor(allFees.length / 2)] : 0,
    feeMax: allFees.length > 0 ? allFees[allFees.length - 1] : 0,
    topCities: Object.entries(cityMerge)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([city, count]) => ({ city, count })),
    availableCount
  };
}

/**
 * Build the alias set for a practice area as a case-insensitive regex.
 * Used for finding matching lawyers in detail queries.
 */
export function buildAliasRegex(name: string, aliases: string[]): RegExp {
  const terms = [name];
  if (Array.isArray(aliases)) terms.push(...aliases);
  const escaped = terms.map(t => escapeRegex(t.trim())).filter(t => t.length > 0);
  return new RegExp(escaped.join('|'), 'i');
}

/**
 * Get the hero summary ribbon data: total areas, total advocates, total categories, total Acts.
 * Cached with the same TTL.
 */
export async function getHeroSummary(): Promise<HeroSummary> {
  const cached = getCached<HeroSummary>('heroSummary');
  if (cached) return cached;

  const shared = await getCache(REDIS_HERO_SUMMARY_KEY) as HeroSummary | null;
  if (shared) {
    setCached('heroSummary', shared);
    return shared;
  }

  const [totalAreas, categories, specMap, actsResult] = await Promise.all([
    PracticeAreaModel.countDocuments({ isPublished: { $ne: false } }),
    PracticeAreaModel.distinct('category', { isPublished: { $ne: false } }),
    buildSpecCountMap(),
    PracticeAreaModel.aggregate<{ acts: string[] }>([
      { $match: { isPublished: { $ne: false } } },
      { $unwind: '$relevantActs' },
      { $group: { _id: null, acts: { $addToSet: '$relevantActs' } } }
    ])
  ]);

  // Sum all unique advocate counts from the spec map
  let totalAdvocates = 0;
  const counted = new Set<string>();
  const allAreas = await PracticeAreaModel.find({ isPublished: { $ne: false } }, 'name aliases')
    .lean<Pick<LeanPracticeArea, 'name' | 'aliases'>[]>();
  for (const area of allAreas) {
    const keys = new Set<string>();
    keys.add(area.name.toLowerCase().trim());
    if (Array.isArray(area.aliases)) {
      area.aliases.forEach((a: string) => keys.add(a.toLowerCase().trim()));
    }
    for (const key of keys) {
      if (!counted.has(key) && specMap[key]) {
        totalAdvocates += specMap[key].totalCount;
        counted.add(key);
      }
    }
  }

  const summary = {
    totalAreas,
    totalAdvocates,
    totalCategories: categories.length,
    totalActsLinked: actsResult[0]?.acts?.length || 0
  };

  setCached('heroSummary', summary);
  void setCache(REDIS_HERO_SUMMARY_KEY, summary, 300);
  return summary;
}

/**
 * Fetches lightweight BareAct metadata with server-computed section counts via aggregation
 * so full chapter/section subdocuments are never loaded into Node memory.
 */
async function getBareActIndex(): Promise<BareActIndexEntry[]> {
  const cached = getCached<BareActIndexEntry[]>('bareActIndex');
  if (cached) return cached;

  const docs = await BareAct.aggregate<BareActIndexEntry>([
    {
      $project: {
        _id: 0,
        actName: 1,
        shortName: 1,
        year: 1,
        legacy_short_names: 1,
        sectionCount: {
          $reduce: {
            input: { $ifNull: ['$chapters', []] },
            initialValue: 0,
            in: { $add: ['$$value', { $size: { $ifNull: ['$$this.sections', []] } }] }
          }
        }
      }
    }
  ]);

  setCached('bareActIndex', docs);
  return docs;
}

/**
 * Resolves raw statutory act strings into canonical BareAct metadata & deep links
 * using parenthetical acronyms, exact short names, exact act names, and year-stripped matching.
 */
export async function resolveBareActs(actNames: string[]): Promise<ResolvedBareActSummary[]> {
  if (!Array.isArray(actNames) || actNames.length === 0) return [];

  const acts = await getBareActIndex();

  return actNames.map((rawActName: string) => {
    const cleanName = String(rawActName || '').trim();
    const upper = cleanName.toUpperCase();
    const parenMatch = cleanName.match(/\(([A-Za-z0-9_-]+)\)/);
    const parenShort = parenMatch ? parenMatch[1].toUpperCase() : null;

    let matched: BareActIndexEntry | undefined;

    if (parenShort) {
      matched = acts.find(a =>
        (a.shortName && a.shortName.toUpperCase() === parenShort) ||
        (a.legacy_short_names || []).some(l => String(l).toUpperCase() === parenShort)
      );
    }

    if (!matched && upper) {
      matched = acts.find(a =>
        (a.shortName && a.shortName.toUpperCase() === upper) ||
        (a.legacy_short_names || []).some(l => String(l).toUpperCase() === upper)
      );
    }

    if (!matched && upper) {
      matched = acts.find(a => a.actName && a.actName.toUpperCase() === upper);
    }

    if (!matched && upper) {
      const cleanUpper = upper.replace(/\b(18|19|20)\d{2}\b/g, '').replace(/[^A-Z0-9\s]/g, '').trim();
      if (cleanUpper.length >= 6) {
        matched = acts.find(a => {
          const cleanAct = (a.actName || '').toUpperCase().replace(/\b(18|19|20)\d{2}\b/g, '').replace(/[^A-Z0-9\s]/g, '').trim();
          return cleanAct === cleanUpper || (cleanAct.length >= 8 && cleanAct.includes(cleanUpper));
        });
      }
    }

    const fallbackYearMatch = cleanName.match(/\b(18|19|20)\d{2}\b/);
    const fallbackYear = fallbackYearMatch ? parseInt(fallbackYearMatch[0], 10) : null;

    return {
      name: cleanName,
      shortName: matched ? matched.shortName : (parenShort || null),
      year: matched ? matched.year : fallbackYear,
      sectionCount: matched ? (matched.sectionCount || 0) : 0,
      deepLink: matched ? `/laws/${matched.shortName}` : null,
      isResolved: !!matched
    };
  });
}

/**
 * Counts landmark JudicialDecisions matching each area in the provided slice
 * using a single scoped DB query and discarding short (< 2 char) act tokens.
 */
export async function countLandmarksForAreas(
  areas: Array<{ id: string; name?: string; relevantActs?: string[] }>
): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  if (!Array.isArray(areas) || areas.length === 0) return counts;

  const actTokenSet = new Set<string>();
  const issueKeywordSet = new Set<string>();

  for (const area of areas) {
    counts[area.id] = 0;
    const areaNameLower = String(area.name || '').trim().toLowerCase();
    if (areaNameLower.length >= 3) issueKeywordSet.add(areaNameLower);

    for (const rawAct of area.relevantActs || []) {
      const cleanAct = String(rawAct || '').trim().toLowerCase();
      if (cleanAct.length >= 2) actTokenSet.add(cleanAct);
    }
  }

  const orClauses: QueryFilter<IJudicialDecision>[] = [];
  for (const actToken of actTokenSet) {
    orClauses.push({ connectedActs: { $regex: new RegExp(escapeRegex(actToken), 'i') } });
  }
  for (const kw of issueKeywordSet) {
    orClauses.push({ issues: { $regex: new RegExp(escapeRegex(kw), 'i') } });
  }

  if (orClauses.length === 0) return counts;

  const candidateDecisions = await JudicialDecision.find(
    { isLandmark: true, $or: orClauses },
    'connectedActs issues'
  ).lean<JudicialDecisionCandidate[]>();

  for (const area of areas) {
    const areaNameLower = String(area.name || '').trim().toLowerCase();
    const acts = (area.relevantActs || [])
      .map(act => String(act || '').trim().toLowerCase())
      .filter(act => act.length >= 2);

    counts[area.id] = candidateDecisions.filter((j) => {
      const actsMatch = (j.connectedActs || []).some((ca: string) => {
        const cleanCa = String(ca || '').trim().toLowerCase();
        return cleanCa.length >= 2 && acts.some(act => cleanCa.includes(act) || act.includes(cleanCa));
      });
      const issueMatch = areaNameLower.length >= 3 &&
        (j.issues || []).some((iss: string) => String(iss || '').toLowerCase().includes(areaNameLower));
      return actsMatch || issueMatch;
    }).length;
  }

  return counts;
}

const ALLOWED_PRACTICE_AREA_FIELDS = [
  'name', 'name_hi', 'icon', 'category', 'description', 'description_hi',
  'tagline', 'simpleDescription', 'simpleDescription_hi', 'simpleTagline',
  'accent', 'subfields', 'relevantActs', 'typicalForums', 'aliases',
  'faqs', 'forumJourney', 'documentsChecklist', 'popular', 'isPublished',
  'isFeatured', 'sortOrder', 'provenance'
] as const;

export type AllowedPracticeAreaField = (typeof ALLOWED_PRACTICE_AREA_FIELDS)[number];
export type SanitizedPracticeAreaInput = Partial<Pick<IPracticeArea, AllowedPracticeAreaField>>;

/**
 * Picks strictly allowlisted PracticeArea fields to prevent mass-assignment
 * into internal fields such as _id, id, version, viewCount, or ctaCount.
 */
export function pickPracticeAreaFields(
  raw: Record<string, unknown> | null | undefined
): SanitizedPracticeAreaInput {
  if (!raw || typeof raw !== 'object') return {};
  const sanitized: Record<string, unknown> = {};
  for (const field of ALLOWED_PRACTICE_AREA_FIELDS) {
    if (raw[field] !== undefined) {
      sanitized[field] = raw[field];
    }
  }
  return sanitized as SanitizedPracticeAreaInput;
}

/** Canonical slug generator kept strictly in sync with admin frontend slugify(). */
export function slugifyPracticeAreaId(text: string): string {
  return String(text || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)+/g, '');
}

/**
 * Canonical 100-point taxonomy completeness score shared with Admin UI computeHealthScore().
 */
export function computeAreaCompletenessScore(
  area: Partial<IPracticeArea> | Record<string, unknown> | null | undefined
): number {
  if (!area || typeof area !== 'object') return 0;
  const record = area as Record<string, unknown>;
  const trimLen = (v: unknown) => (typeof v === 'string' ? v.trim().length : 0);
  const nonEmptyArray = (v: unknown) =>
    Array.isArray(v) ? v.filter(item => String(item ?? '').trim().length > 0) : [];

  const subfields = nonEmptyArray(record['subfields']);
  const relevantActs = nonEmptyArray(record['relevantActs']);
  const typicalForums = nonEmptyArray(record['typicalForums']);
  const aliases = nonEmptyArray(record['aliases']);
  const validFaqs = Array.isArray(record['faqs'])
    ? record['faqs'].filter((f): f is { q?: string; a?: string } => {
      const entry = typeof f === 'object' && f !== null ? (f as Record<string, unknown>) : null;
      return Boolean(entry && trimLen(entry['q']) > 0 && trimLen(entry['a']) > 0);
    })
    : [];
  const validJourney = Array.isArray(record['forumJourney'])
    ? record['forumJourney'].filter((j): j is { stage?: string; forum?: string } => {
      const entry = typeof j === 'object' && j !== null ? (j as Record<string, unknown>) : null;
      return Boolean(entry && trimLen(entry['stage']) > 0 && trimLen(entry['forum']) > 0);
    })
    : [];

  const earned =
    (trimLen(record['name']) > 0 ? 5 : 0) +
    (trimLen(record['name_hi']) > 0 ? 5 : 0) +
    (trimLen(record['description']) > 20 ? 12 : 0) +
    (trimLen(record['description_hi']) > 10 ? 8 : 0) +
    (trimLen(record['simpleDescription']) > 10 ? 10 : 0) +
    (trimLen(record['simpleTagline']) > 0 ? 5 : 0) +
    (subfields.length >= 3 ? 10 : (subfields.length > 0 ? 5 : 0)) +
    (relevantActs.length >= 2 ? 15 : (relevantActs.length === 1 ? 8 : 0)) +
    (typicalForums.length > 0 ? 5 : 0) +
    (aliases.length > 0 ? 5 : 0) +
    (validFaqs.length >= 2 ? 10 : (validFaqs.length === 1 ? 5 : 0)) +
    (validJourney.length >= 2 ? 10 : (validJourney.length === 1 ? 5 : 0));

  return Math.round(earned);
}