import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import { asyncHandler } from '../../utils/asyncHandler';
import Lawyer from '../../models/Lawyer';
import PracticeAreaModel from '../../models/PracticeArea';
import JudicialDecision from '../../models/JudicialDecision';
import PracticeSearchLog from '../../models/PracticeSearchLog';
import { QueryFilter } from 'mongoose';
import { escapeRegex } from '../../utils/escapeRegex';
import { optionalAuth, AuthenticatedRequest } from '../../middlewares/auth';
import SavedCasePack from '../../models/SavedCasePack';
import Notification from '../../models/Notification';
import { waitForCatalogReady } from '../../utils/legalPlatformMigrator';
import {
  LeanPracticeArea,
  ResolvedBareActSummary,
  buildSpecCountMap,
  resolveAreaStats,
  buildAliasRegex,
  getHeroSummary,
  resolveBareActs
} from '../../services/practiceAreaService';
import type { IJudicialDecision } from '../../models/JudicialDecision';

interface FeaturedLawyerCard {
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

interface LandmarkDecisionSummary {
  caseId?: string;
  title?: string;
  citation?: string;
  court?: string;
  decisionDate?: Date | string;
  holding?: string;
  ratioDecidendi?: string;
  treatment?: string;
  officialDocumentUrl?: string;
  bench?: string[];
  issues?: string[];
  connectedSections?: string[];
  summary?: string;
  isGeneralLandmark?: boolean;
}

const router = Router();

const buildAreaQuery = (id: string) => {
  const isObjectId = /^[0-9a-fA-F]{24}$/.test(id);
  return isObjectId ? { $or: [{ id }, { _id: id }] } : { id };
};

// ── Bounded Rate-limit helpers for track / search-miss ──────────────────

const trackRateMap = new Map<string, number>();
const TRACK_WINDOW_MS = 10_000; // one event per IP per 10 s
const MAX_TRACK_KEYS = 10_000;

setInterval(() => {
  const cutoff = Date.now() - TRACK_WINDOW_MS;
  for (const [k, ts] of trackRateMap.entries()) {
    if (ts < cutoff) trackRateMap.delete(k);
  }
}, 60_000).unref();

function isRateLimited(key: string): boolean {
  const now = Date.now();
  const last = trackRateMap.get(key);
  if (last !== undefined && now - last < TRACK_WINDOW_MS) {
    return true;
  }
  if (trackRateMap.size >= MAX_TRACK_KEYS) {
    const cutoff = now - TRACK_WINDOW_MS;
    for (const [k, ts] of trackRateMap.entries()) {
      if (ts < cutoff || trackRateMap.size >= MAX_TRACK_KEYS) {
        trackRateMap.delete(k);
      } else {
        break;
      }
    }
  }
  trackRateMap.set(key, now);
  return false;
}

// ═══════════════════════════════════════════════════════════════════════════
// 1. GET /practice-areas — Full published list + hero summary + categories
//    Client filters/sorts locally (dataset < 100 items, one fetch).
//    Uses aggregation-based stats (fixes B5). Cache-Control + ETag.
// ═══════════════════════════════════════════════════════════════════════════

router.get('/practice-areas', asyncHandler(async (req: Request, res: Response) => {
  await waitForCatalogReady();
  const [areasFromDb, specMap, heroSummary] = await Promise.all([
    PracticeAreaModel.find({ isPublished: { $ne: false } })
      .sort({ sortOrder: 1, popular: -1, name: 1 })
      .lean<LeanPracticeArea[]>(),
    buildSpecCountMap(),
    getHeroSummary()
  ]);

  // Enrich each area with live stats from the aggregation pipeline
  const enriched = areasFromDb.map(area => {
    const stats = resolveAreaStats(area.name, area.aliases || [], specMap);
    return {
      id: area.id,
      name: area.name,
      name_hi: area.name_hi || '',
      icon: area.icon,
      category: area.category,
      description: area.description,
      description_hi: area.description_hi || '',
      tagline: area.tagline || '',
      simpleDescription: area.simpleDescription || '',
      simpleDescription_hi: area.simpleDescription_hi || '',
      simpleTagline: area.simpleTagline || '',
      accent: area.accent || 'blue',
      subfields: area.subfields || [],
      relevantActs: area.relevantActs || [],
      typicalForums: area.typicalForums || [],
      aliases: area.aliases || [],
      faqs: area.faqs || [],
      forumJourney: area.forumJourney || [],
      documentsChecklist: area.documentsChecklist || [],
      popular: area.popular || false,
      isFeatured: area.isFeatured || false,
      sortOrder: area.sortOrder ?? 0,
      // Live stats from aggregation
      advocateCount: stats.totalCount,
      verifiedAdvocateCount: stats.verifiedCount,
      avgExperience: stats.avgExperience,
      avgRating: stats.avgRating,
      feeRange: { min: stats.feeMin, median: stats.feeMedian, max: stats.feeMax },
      topCities: stats.topCities,
      availableNow: stats.availableCount
    };
  });

  // Categories with counts — from the full published set
  const catMap = new Map<string, number>();
  areasFromDb.forEach(p => {
    const cat = p.category || 'General';
    catMap.set(cat, (catMap.get(cat) || 0) + 1);
  });
  const allCategories = ['All', ...Array.from(catMap.keys()).sort()];
  const categoriesWithCounts = allCategories.map(cat => ({
    name: cat,
    count: cat === 'All' ? areasFromDb.length : (catMap.get(cat) || 0)
  }));

  // ETag for client-side caching
  const etag = crypto
    .createHash('md5')
    .update(JSON.stringify({ enriched, heroSummary }))
    .digest('hex');

  res.set('ETag', `"${etag}"`);
  res.set('Cache-Control', 'public, max-age=0, must-revalidate');

  if (req.headers['if-none-match'] === `"${etag}"`) {
    res.status(304).end();
    return;
  }

  res.json({
    success: true,
    totalCount: enriched.length,
    isDatabaseSourced: true,
    summary: heroSummary,
    categories: categoriesWithCounts,
    data: enriched
  });
}));

// ═══════════════════════════════════════════════════════════════════════════
// 2. GET /practice-areas/:id — Full dossier with real advocate count
//    Uses separate count query (fixes B4), escaped regex (fixes B3).
// ═══════════════════════════════════════════════════════════════════════════

router.get('/practice-areas/:id', asyncHandler(async (req: Request, res: Response) => {
  const rawId = req.params['id'];
  const id = (Array.isArray(rawId) ? rawId[0] : (rawId as string)) || '';

  // Escape user input for regex safety (fixes B3)
  const escapedId = escapeRegex(id);
  const target = await PracticeAreaModel.findOne({
    $or: [{ id }, { name: { $regex: new RegExp(`^${escapedId}$`, 'i') } }],
    isPublished: { $ne: false }
  }).lean<LeanPracticeArea | null>();

  if (!target) {
    res.status(404).json({ success: false, message: `Practice area "${id}" not found.` });
    return;
  }

  // Get area stats from aggregation (fixes B4 — no longer capped at 6)
  const specMap = await buildSpecCountMap();
  const stats = resolveAreaStats(
    target.name,
    target.aliases || [],
    specMap
  );

  // Build safe regex for lawyer matching (fixes B3)
  const aliasRegex = buildAliasRegex(
    target.name,
    target.aliases || []
  );

  // Fetch top 6 featured lawyers (preview only; real count is from stats)
  let featuredLawyers: FeaturedLawyerCard[] = [];
  try {
    featuredLawyers = await Lawyer.find({
      isVerified: true,
      specializations: { $regex: aliasRegex }
    })
      .select('name city rating experience consultationFee avatarUrl isVerified specializations languagesSpoken isAvailable')
      .sort({ rating: -1, experience: -1 })
      .limit(6)
      .lean<FeaturedLawyerCard[]>();
  } catch (err) {
    console.warn('[publicPracticeRoutes] Featured lawyers lookup failed:', err);
  }

  // Resolve linked Bare Acts to deep links without loading chapters into memory
  let resolvedActs: Array<Pick<ResolvedBareActSummary, 'name' | 'shortName' | 'year' | 'sectionCount' | 'deepLink'>> = [];
  try {
    const actNames = Array.isArray(target.relevantActs) ? target.relevantActs : [];
    const resolved = await resolveBareActs(actNames);
    resolvedActs = resolved.map(({ name, shortName, year, sectionCount, deepLink }) => ({
      name,
      shortName,
      year,
      sectionCount,
      deepLink
    }));
  } catch (err) {
    console.warn('[publicPracticeRoutes] BareAct resolution failed:', err);
  }

  // Resolve landmark judicial decisions with flexible statutory matching
  let landmarkDecisions: LandmarkDecisionSummary[] = [];
  try {
    const rawActs = Array.isArray(target.relevantActs) ? target.relevantActs : [];

    // Extract core statutory keywords (e.g. "Bharatiya Nyaya Sanhita (BNS)" -> "Bharatiya Nyaya Sanhita")
    const searchTerms: string[] = rawActs.map((a: string) =>
      a.replace(/\s*\([^)]*\)/g, '')
        .replace(/,\s*\d{4}/g, '')
        .replace(/\b(18|19|20)\d{2}\b/g, '')
        .replace(/Sec(tion)?\s*\d+/gi, '')
        .replace(/Art(icle)?\s*\d+/gi, '')
        .trim()
    ).filter((t: string) => t.length > 2);

    // Include common statutory acronyms (BNS, BNSS, BSA, IPC, CrPC, IT Act, DPDP, NI Act, RERA, POSH, MACT, IBC)
    rawActs.forEach((a: string) => {
      const match = a.match(/\b(BNS|BNSS|BSA|IPC|CrPC|IT Act|DPDP|NI Act|RERA|POSH|MACT|IBC|HMA|DV Act|NDPS)\b/i);
      if (match && !searchTerms.includes(match[1])) {
        searchTerms.push(match[1]);
      }
    });

    const orClauses: QueryFilter<IJudicialDecision>[] = searchTerms.map(term => ({
      connectedActs: { $regex: new RegExp(escapeRegex(term), 'i') }
    }));

    if (target.name) {
      const areaKeyword = target.name.replace(/&.*/, '').trim();
      if (areaKeyword.length > 3) {
        orClauses.push({ issues: { $regex: new RegExp(escapeRegex(areaKeyword), 'i') } });
      }
    }

    if (orClauses.length > 0) {
      landmarkDecisions = await JudicialDecision.find({
        $or: orClauses,
        isLandmark: true
      })
        .select('caseId title citation court decisionDate holding ratioDecidendi treatment officialDocumentUrl bench issues connectedSections summary')
        .limit(4)
        .lean<LandmarkDecisionSummary[]>();
    }

    // Tag general constitutional precedents explicitly when no area-specific decisions matched
    if (landmarkDecisions.length === 0) {
      const generalLandmarks = await JudicialDecision.find({ isLandmark: true })
        .select('caseId title citation court decisionDate holding ratioDecidendi treatment officialDocumentUrl bench issues connectedSections summary')
        .sort({ decisionDate: -1 })
        .limit(3)
        .lean<LandmarkDecisionSummary[]>();
      landmarkDecisions = generalLandmarks.map(doc => ({ ...doc, isGeneralLandmark: true }));
    }
  } catch (err) {
    console.warn('[publicPracticeRoutes] Landmark decisions lookup failed:', err);
  }

  res.json({
    success: true,
    data: {
      ...target,
      // Real stats from aggregation (B4 fix — true count, not .limit(6).length)
      advocateCount: stats.totalCount,
      verifiedAdvocateCount: stats.verifiedCount,
      avgExperience: stats.avgExperience,
      avgRating: stats.avgRating,
      feeRange: { min: stats.feeMin, median: stats.feeMedian, max: stats.feeMax },
      topCities: stats.topCities,
      availableNow: stats.availableCount,
      // Previews
      featuredLawyers,
      resolvedActs,
      landmarkDecisions
    }
  });
}));

// ═══════════════════════════════════════════════════════════════════════════
// 3. POST /practice-areas/:id/track — Increment view/CTA counter
//    IP rate-limited (one event per 10 s).
// ═══════════════════════════════════════════════════════════════════════════

router.post('/practice-areas/:id/track', asyncHandler(async (req: Request, res: Response) => {
  const rawId = req.params['id'];
  const id = (Array.isArray(rawId) ? rawId[0] : (rawId as string)) || '';
  const event = req.body?.event;
  if (!event || !['view', 'cta'].includes(event)) {
    res.status(400).json({ success: false, message: 'event must be "view" or "cta"' });
    return;
  }

  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  const rateKey = `${ip}:${id}:${event}`;
  if (isRateLimited(rateKey)) {
    res.json({ success: true, message: 'Rate limited, not counted' });
    return;
  }

  const field = event === 'view' ? 'viewCount' : 'ctaCount';
  await PracticeAreaModel.updateOne(buildAreaQuery(id), { $inc: { [field]: 1 } });

  res.json({ success: true });
}));

// ═══════════════════════════════════════════════════════════════════════════
// 4. POST /practice-areas/search-miss — Log zero-result public searches
//    Stored in a lightweight collection for admin "demand gaps" panel.
// ═══════════════════════════════════════════════════════════════════════════

router.post('/practice-areas/search-miss', asyncHandler(async (req: Request, res: Response) => {
  const query = (req.body?.query || '').trim().toLowerCase();
  if (!query || query.length < 3) {
    res.status(400).json({ success: false, message: 'query must be at least 3 characters' });
    return;
  }

  await PracticeSearchLog.findOneAndUpdate(
    { query },
    { $inc: { count: 1 }, $set: { lastSeen: new Date() } },
    { upsert: true }
  );

  res.json({ success: true });
}));

// ═══════════════════════════════════════════════════════════════════════════
// 5. GET /practice-areas/:id/lawyer-position — Lawyer Competitive Position (L2)
// ═══════════════════════════════════════════════════════════════════════════

router.get('/practice-areas/:id/lawyer-position', optionalAuth, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const rawId = req.params['id'];
  const id = (Array.isArray(rawId) ? rawId[0] : (rawId as string)) || '';
  const escapedId = escapeRegex(id);

  const target = await PracticeAreaModel.findOne({
    $or: [{ id }, { name: { $regex: new RegExp(`^${escapedId}$`, 'i') } }],
    isPublished: { $ne: false }
  }).lean<LeanPracticeArea | null>();

  if (!target) {
    res.status(404).json({ success: false, message: 'Practice area not found' });
    return;
  }

  const aliasRegex = buildAliasRegex(target.name, target.aliases || []);
  const specMap = await buildSpecCountMap();
  const stats = resolveAreaStats(target.name, target.aliases || [], specMap);

  interface CityLawyerRankRow {
    name?: string;
    city?: string;
    rating?: number;
    experience?: number;
    consultationFee?: number;
    specializations?: string[];
  }
  let lawyer: CityLawyerRankRow | null = null;
  if (req.userId) {
    lawyer = await Lawyer.findOne({
      $or: [{ _id: req.userId }, { userId: req.userId }]
    }).lean<CityLawyerRankRow | null>();
  }

  const city = ((req.query['city'] as string) || lawyer?.city || '').trim();
  const parsedFee = Number(req.query['fee']);
  const userFee: number | null =
    typeof lawyer?.consultationFee === 'number' && lawyer.consultationFee > 0
      ? lawyer.consultationFee
      : (Number.isFinite(parsedFee) && parsedFee > 0 ? parsedFee : null);
  const userRating: number | null =
    typeof lawyer?.rating === 'number' && lawyer.rating > 0 ? lawyer.rating : null;

  // Query verified advocates in this city with this specialization (when city is known)
  const lawyersInCity = city
    ? await Lawyer.find({
      isVerified: true,
      city: { $regex: new RegExp(`^${escapeRegex(city)}$`, 'i') },
      specializations: { $regex: aliasRegex }
    })
      .select('name city rating experience consultationFee')
      .sort({ rating: -1, experience: -1 })
      .lean<CityLawyerRankRow[]>()
    : [];

  const totalInCity = lawyersInCity.length;
  const rank =
    totalInCity > 0 && userRating !== null
      ? lawyersInCity.filter(l => (l.rating || 0) > userRating).length + 1
      : null;
  const percentile =
    rank !== null && totalInCity > 0
      ? Math.min(99, Math.max(1, Math.round(((totalInCity - rank + 1) / totalInCity) * 100)))
      : null;
  const medianFee = stats.feeMedian > 0 ? stats.feeMedian : null;
  const diff = userFee !== null && medianFee !== null ? userFee - medianFee : null;

  res.json({
    success: true,
    data: {
      isPracticingInArea: lawyer ? (lawyer.specializations || []).some((s: string) => aliasRegex.test(s)) : true,
      lawyerName: lawyer?.name || 'Advocate',
      city: city || null,
      rank,
      totalInCity,
      userFee,
      medianFee,
      diff,
      percentile:
        percentile !== null
          ? (percentile >= 75 ? `Top ${100 - percentile + 5}% Leader` : 'Competitive Practice Tier')
          : 'Unbenchmarked City',
      verifiedCompetitors: lawyersInCity.slice(0, 3).map(l => ({
        name: l.name,
        rating: l.rating,
        experience: l.experience,
        fee: l.consultationFee
      }))
    }
  });
}));

// ═══════════════════════════════════════════════════════════════════════════
// 6. GET /practice-areas/:id/demand — Demand Intelligence & Gaps (L3)
// ═══════════════════════════════════════════════════════════════════════════

router.get('/practice-areas/:id/demand', asyncHandler(async (req: Request, res: Response) => {
  const rawId = req.params['id'];
  const id = (Array.isArray(rawId) ? rawId[0] : (rawId as string)) || '';
  const escapedId = escapeRegex(id);

  const target = await PracticeAreaModel.findOne({
    $or: [{ id }, { name: { $regex: new RegExp(`^${escapedId}$`, 'i') } }],
    isPublished: { $ne: false }
  }).lean<LeanPracticeArea | null>();

  if (!target) {
    res.status(404).json({ success: false, message: 'Practice area not found' });
    return;
  }

  const specMap = await buildSpecCountMap();
  const stats = resolveAreaStats(target.name, target.aliases || [], specMap);

  const viewCount = target.viewCount || 0;
  const ctaCount = target.ctaCount || 0;
  const monthlySearches = viewCount + ctaCount;

  // Underserved areas — only from real topCities data where advocate coverage is thin
  const underservedCities = (stats.topCities || [])
    .filter(tc => tc.count <= 3 && tc.count > 0)
    .slice(0, 4)
    .map(tc => ({
      city: tc.city,
      advocates: tc.count,
      searches: 0,
      gapRatio: 0
    }));

  res.json({
    success: true,
    data: {
      areaId: target.id,
      name: target.name,
      monthlySearches,
      growthPercentage: null, // Not yet tracked — requires time-series analytics
      demandLevel: monthlySearches === 0 ? 'Not yet measured' : (monthlySearches > 800 ? 'High' : 'Moderate'),
      underservedCities
    }
  });
}));

// ═══════════════════════════════════════════════════════════════════════════
// 7. GET /practice-areas/:id/my-matter — Client Active Matter (C1)
// ═══════════════════════════════════════════════════════════════════════════

router.get('/practice-areas/:id/my-matter', optionalAuth, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const rawId = req.params['id'];
  const id = (Array.isArray(rawId) ? rawId[0] : (rawId as string)) || '';
  const escapedId = escapeRegex(id);

  const target = await PracticeAreaModel.findOne({
    $or: [{ id }, { name: { $regex: new RegExp(`^${escapedId}$`, 'i') } }],
    isPublished: { $ne: false }
  }).lean<LeanPracticeArea | null>();

  if (!target) {
    res.status(404).json({ success: false, message: 'Practice area not found' });
    return;
  }

  if (!req.userId) {
    res.json({ success: true, data: { hasActiveMatter: false } });
    return;
  }

  const category = target.category || '';
  const name = target.name || '';

  const pack = await SavedCasePack.findOne({
    userId: req.userId,
    $or: [
      { category: { $regex: new RegExp(escapeRegex(category), 'i') } },
      { category: { $regex: new RegExp(escapeRegex(name), 'i') } }
    ]
  }).sort({ savedAt: -1 }).lean();

  if (!pack) {
    res.json({ success: true, data: { hasActiveMatter: false } });
    return;
  }

  const steps = pack.roadmap?.steps || [];
  const currentStageIndex = steps.length > 2 ? 2 : 1;

  res.json({
    success: true,
    data: {
      hasActiveMatter: true,
      packId: String(pack._id),
      title: `${pack.category} matter (${pack.location})`,
      currentStageIndex,
      totalStages: Math.max(steps.length, target.forumJourney?.length || 4),
      stageName: steps[currentStageIndex - 1]?.title || 'Document preparation & consultation',
      location: pack.location,
      documentsCount: pack.roadmap?.documents?.length || 0,
      savedAt: pack.savedAt
    }
  });
}));

// ═══════════════════════════════════════════════════════════════════════════
// 8. POST /practice-areas/:id/alert — Advocate Availability Alert (C6)
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Registers an advocate availability alert for a designated practice area and location.
 *
 * @route POST /api/info/practice-areas/:id/alert
 * @param req.params.id Unique slug identifier for the practice area
 * @param req.body.city Target municipal jurisdiction for geo-filtering
 * @param req.body.alertType Alert trigger ('available_now' | 'free_consult')
 * @param req.body.channels Array of delivery mechanisms (['in_app', 'email'])
 * @returns 200 JSON with subscription confirmation and dispatch details
 */
router.post('/practice-areas/:id/alert', optionalAuth, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const rawId = req.params['id'];
  const id = (Array.isArray(rawId) ? rawId[0] : (rawId as string)) || '';
  const { city, alertType, channels } = req.body || {};

  const area = await PracticeAreaModel.findOne(buildAreaQuery(id)).lean();
  const areaId = area?.id || id;
  const areaName = area?.name || id;
  const channelList = Array.isArray(channels) && channels.length > 0 ? channels : ['in_app', 'email'];

  try {
    if (req.userId) {
      // Clean up previous active alert notification for this practice area to prevent notification clutter
      const matchIds = Array.from(new Set([areaId, id].filter(Boolean)));
      await Notification.deleteMany({
        recipientUserId: req.userId,
        'metadata.practiceAreaId': { $in: matchIds }
      });

      await Notification.create({
        notifId: `alert_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        recipientUserId: req.userId,
        type: 'legal',
        title: `Alert Active: ${areaName}`,
        summary: `You will be notified via ${channelList.join(' & ')} when ${alertType === 'free_consult' ? 'free consultation (₹0)' : 'verified'} advocates become available in ${city || 'your city'}.`,
        icon: 'bell',
        actionUrl: `/specializations?area=${areaId}`,
        isRead: false,
        priority: 'normal',
        metadata: {
          practiceAreaId: areaId,
          city: city || 'All Cities',
          alertType: alertType || 'available_now',
          channels: channelList,
          subscribedAt: new Date()
        }
      });
    }
  } catch (err) {
    console.warn('Failed to record notification for availability alert', err);
  }

  res.json({
    success: true,
    subscribed: true,
    alertType: alertType || 'available_now',
    channels: channelList,
    message: `Availability alert activated for ${city || 'your city'}. We will notify you promptly.`
  });
}));

// ═══════════════════════════════════════════════════════════════════════════
// 9. GET /practice-areas/:id/alert-status — Check user subscription status
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Checks whether the authenticated user has an active alert subscription for a practice area.
 *
 * @route GET /api/info/practice-areas/:id/alert-status
 * @param req.params.id Unique slug identifier for the practice area
 * @returns 200 JSON with { subscribed: boolean, alertType?, city?, channels? }
 */
router.get('/practice-areas/:id/alert-status', optionalAuth, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const rawId = req.params['id'];
  const id = (Array.isArray(rawId) ? rawId[0] : (rawId as string)) || '';
  if (!req.userId) {
    return res.json({ subscribed: false });
  }

  const area = await PracticeAreaModel.findOne(buildAreaQuery(id), 'id').lean();
  const matchIds = Array.from(new Set([area?.id, id].filter(Boolean)));

  const existing = await Notification.findOne({
    recipientUserId: req.userId,
    'metadata.practiceAreaId': { $in: matchIds }
  }).sort({ createdAt: -1 }).lean();

  if (existing && existing.metadata) {
    return res.json({
      subscribed: true,
      alertType: existing.metadata.alertType || 'available_now',
      city: existing.metadata.city || '',
      channels: existing.metadata.channels || ['in_app', 'email'],
      createdAt: existing.createdAt
    });
  }

  return res.json({ subscribed: false });
}));

// ═══════════════════════════════════════════════════════════════════════════
// 10. DELETE /practice-areas/:id/alert — Cancel alert subscription
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Unsubscribes the user from availability alerts for a specific practice area.
 *
 * @route DELETE /api/info/practice-areas/:id/alert
 * @param req.params.id Unique slug identifier for the practice area
 * @returns 200 JSON with cancellation confirmation
 */
router.delete('/practice-areas/:id/alert', optionalAuth, asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const rawId = req.params['id'];
  const id = (Array.isArray(rawId) ? rawId[0] : (rawId as string)) || '';
  if (req.userId) {
    const area = await PracticeAreaModel.findOne(buildAreaQuery(id), 'id').lean();
    const matchIds = Array.from(new Set([area?.id, id].filter(Boolean)));
    await Notification.deleteMany({
      recipientUserId: req.userId,
      'metadata.practiceAreaId': { $in: matchIds }
    });
  }

  res.json({
    success: true,
    subscribed: false,
    message: 'Availability alert turned off successfully.'
  });
}));

export default router;