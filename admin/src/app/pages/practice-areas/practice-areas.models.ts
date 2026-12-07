/**
 * Shared domain types for the Admin Practice Areas management module.
 * Constants and helper functions are re-exported from practice-areas.constants.ts.
 */
export * from './practice-areas.constants';

export interface PracticeAreaFeaturedLawyer {
  _id?: string;
  name: string;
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

export interface PracticeAreaResolvedAct {
  name: string;
  shortName: string | null;
  year: number | null;
  sectionCount: number;
  deepLink: string | null;
  isResolved?: boolean;
}

export interface PracticeAreaLandmarkDecision {
  _id?: string;
  caseId?: string;
  title: string;
  citation?: string;
  court?: string;
  decisionDate?: string;
  holding?: string;
  ratioDecidendi?: string;
  treatment?: string;
  summary?: string;
  isGeneralLandmark?: boolean;
}

export interface PracticeAreaFacets {
  totalCatalog: number;
  categories: Record<string, number>;
  status: {
    all: number;
    published: number;
    draft: number;
    popular: number;
    featured: number;
    sensitive: number;
    lowHealth: number;
  };
  health: {
    all: number;
    needsWork: number;
    good: number;
    excellent: number;
    missingHi: number;
    missingSimple: number;
    missingFaqs: number;
    missingActs: number;
  };
  advocates: {
    all: number;
    zero: number;
    has: number;
    high: number;
  };
  pinned: number;
}

export interface PracticeAreaQueryParams {
  page?: number;
  limit?: number;
  search?: string;
  category?: string;
  status?: string;
  health?: string;
  advocates?: string;
  pinned?: boolean;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
}

export interface PracticeAreaListResponse {
  success: boolean;
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  categories: string[];
  facets?: PracticeAreaFacets;
  data: PracticeAreaAdminItem[];
}

export interface PracticeAreaLookupResponse {
  success: boolean;
  total: number;
  data: PracticeAreaAdminItem[];
}

export interface PracticeAreaDetailResponse {
  success: boolean;
  data: PracticeAreaAdminItem;
}

export interface PracticeAreaMutationResponse {
  success: boolean;
  message?: string;
  data?: PracticeAreaAdminItem;
}

export interface PracticeAreaToggleResponse {
  success: boolean;
  message?: string;
  data?: {
    popular?: boolean;
    isPublished?: boolean;
    isFeatured?: boolean;
    sortOrder?: number;
    aliases?: string[];
    version?: number;
  };
}

export interface PracticeAreaBulkStatusResponse {
  success: boolean;
  modifiedCount: number;
  message?: string;
}

export interface PracticeAreaBulkDeleteResponse {
  success: boolean;
  deletedCount: number;
  message?: string;
}

export interface PracticeAreaImportResponse {
  success: boolean;
  upserted: number;
  skipped: number;
  skippedInvalid: number;
  message?: string;
}

export interface PracticeAreaAnalyticsSummary {
  total: number;
  published: number;
  drafts: number;
  popular: number;
  featured: number;
  totalAdvocates: number;
}

export interface PracticeAreaCompletenessMetrics {
  avgHealthScore: number;
  lowHealthCount: number;
  lowHealthUnder80Count: number;
  missingHindiCount: number;
  missingActsCount: number;
  missingFaqsCount: number;
  missingSimpleCount: number;
}

export interface PracticeAreaSupplyDeficitItem {
  id: string;
  name: string;
  category: string;
}

export interface PracticeAreaAnalyticsData {
  summary: PracticeAreaAnalyticsSummary;
  completeness: PracticeAreaCompletenessMetrics;
  zeroAdvocatePublishedAreas: PracticeAreaSupplyDeficitItem[];
  categoryCounts: Record<string, number>;
  lawyerSpecializationCount: number;
  unmatchedSpecializations: string[];
}

export interface PracticeAreaAnalyticsResponse {
  success: boolean;
  data: PracticeAreaAnalyticsData;
}

export interface PracticeDemandGap {
  _id?: string;
  query: string;
  count: number;
  lastSeen: string;
}

export interface PracticeAreaDemandGapsResponse {
  success: boolean;
  total: number;
  data: PracticeDemandGap[];
}

export interface AuditLogDto {
  _id?: string;
  entityType?: string;
  entityId?: string;
  editedBy?: string;
  editedAt?: string | Date;
  fieldChanged: string;
  previousValue?: unknown;
  newValue?: unknown;
  version?: number;
  changeNote?: string;
}

export interface PracticeAreaHistoryResponse {
  success: boolean;
  total: number;
  data: AuditLogDto[];
}

export interface PracticeAreaActionResponse {
  success: boolean;
  message?: string;
  updatedCount?: number;
}

export type DrilldownFilterType =
  | 'zero-advocates'
  | 'low-health'
  | 'missing-hi'
  | 'missing-acts'
  | 'missing-faqs'
  | 'missing-simple';

export interface PracticeAreaFaq {
  q: string;
  a: string;
  q_hi?: string;
  a_hi?: string;
}

export interface PracticeAreaAdminItem {
  _id?: string;
  id: string;
  name: string;
  name_hi?: string;
  icon: string;
  category: string;
  description: string;
  description_hi?: string;
  tagline?: string;
  simpleDescription?: string;
  simpleDescription_hi?: string;
  simpleTagline?: string;
  accent?: string;
  subfields: string[];
  relevantActs: string[];
  typicalForums: string[];
  aliases: string[];
  faqs: PracticeAreaFaq[];
  forumJourney: { stage: string; forum: string; note?: string }[];
  documentsChecklist: string[];
  popular: boolean;
  isFeatured?: boolean;
  isPublished: boolean;
  sortOrder?: number;
  version: number;
  viewCount?: number;
  ctaCount?: number;
  createdAt?: string;
  updatedAt?: string;
  provenance?: {
    sourceAuthority?: string;
    sourceUrl?: string;
    jurisdiction?: string;
    documentType?: string;
    retrievedAt?: string;
    lastVerifiedAt?: string;
    contentVersion?: number;
  };
  // Live aggregated lawyer & engagement stats
  advocateCount?: number;
  verifiedCount?: number;
  avgExperience?: number;
  avgRating?: number;
  feeRange?: { min: number; median: number; max: number };
  topCities?: { city: string; count: number }[];
  availableCount?: number;
  alertSubscriptionsCount?: number;
  landmarkCount?: number;
  // Detail drawer preview fields
  featuredLawyers?: PracticeAreaFeaturedLawyer[];
  resolvedActs?: PracticeAreaResolvedAct[];
  landmarkDecisions?: PracticeAreaLandmarkDecision[];
  // Pre-computed display properties
  health?: HealthScoreResult;
  isSensitive?: boolean;
}

export interface PracticeAreaFaqForm {
  q: string;
  a: string;
  q_hi: string;
  a_hi: string;
}

export interface PracticeAreaJourneyForm {
  stage: string;
  forum: string;
  note: string;
}

export interface PracticeAreaForm {
  id: string;
  name: string;
  name_hi: string;
  icon: string;
  category: string;
  description: string;
  description_hi: string;
  tagline: string;
  simpleDescription: string;
  simpleDescription_hi: string;
  simpleTagline: string;
  accent: string;
  subfieldsText: string;
  relevantActsText: string;
  typicalForumsText: string;
  aliasesText: string;
  documentsChecklistText: string;
  faqs: PracticeAreaFaqForm[];
  forumJourney: PracticeAreaJourneyForm[];
  popular: boolean;
  isFeatured: boolean;
  isPublished: boolean;
  sortOrder: number;
  changeNote: string;
}

export interface HealthScoreResult {
  score: number;
  label: 'Excellent' | 'Good' | 'Needs Work';
  color: 'emerald' | 'amber' | 'rose';
  breakdown: { item: string; points: number; earned: number }[];
  missingItems: string[];
  missingSummary: string;
}

export interface PracticeAreaColumns {
  order: boolean;
  area: boolean;
  health: boolean;
  advocates: boolean;
  rating: boolean;
  fees: boolean;
  dimensions: boolean;
  status: boolean;
}

export type PracticeAreaSortField = 'sortOrder' | 'name' | 'advocates' | 'rating' | 'health' | 'views';

export type PracticeAreaStatusFilter =
  | 'all'
  | 'published'
  | 'draft'
  | 'featured'
  | 'popular'
  | 'sensitive'
  | 'low-health';

export type PracticeAreaHealthFilter =
  | 'all'
  | 'needs-work'
  | 'good'
  | 'excellent'
  | 'missing-hi'
  | 'missing-simple'
  | 'missing-faqs'
  | 'missing-acts';

export type PracticeAreaAdvocateFilter = 'all' | 'zero' | 'has' | 'high';

export type PracticeAreaPresetFilter =
  | 'all'
  | 'published'
  | 'popular'
  | 'featured'
  | 'sensitive'
  | 'low-health'
  | 'zero-lawyers'
  | 'pinned';

export type EnrichedPracticeArea = PracticeAreaAdminItem & {
  health: HealthScoreResult;
  isSensitive: boolean;
};